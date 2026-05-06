use std::cmp::Reverse;
use std::collections::{HashMap, HashSet};
use std::ffi::OsString;
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
#[cfg(unix)]
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc;
use std::sync::{Arc, LazyLock, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime};

use base64::{engine::general_purpose::STANDARD as BASE64_STANDARD, Engine as _};
use chrono::Utc;
use dirs::home_dir;
use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::json;
use serde_json::Value;
use tauri::{AppHandle, Emitter};
use uuid::Uuid;
use walkdir::WalkDir;

const GIT_SETTINGS_KEY: &str = "settings.git";
const DEFAULT_PAGE_SIZE: i64 = 40;
const MAX_PAGE_SIZE: i64 = 100;
const MAX_PREVIEW_BYTES: usize = 128 * 1024;
const MAX_SEARCH_RESULTS: usize = 24;
const MAX_SEARCH_VISITED: usize = 2000;
const MAX_SEARCH_DEPTH: usize = 6;
const MAX_SKILL_FILE_BYTES: u64 = 1024 * 1024;
const MAX_SKILL_FRONTMATTER_LINES: usize = 30;
const MAX_ATTACHMENT_BYTES: usize = 25 * 1024 * 1024;
const GEMINI_LATEST_SESSION_ID: &str = "__latest__";
const PREVIEW_PERSIST_DEBOUNCE_MS: u64 = 240;
const TERMINAL_OUTPUT_LIMIT: usize = 150_000;
const TERMINAL_COMPLETION_LIMIT: usize = 80;
const SERVICE_OUTPUT_LIMIT: usize = 120_000;
const RUNTIME_EVENT_NAME: &str = "vibe://runtime-event";
const TERMINAL_OUTPUT_EVENT_NAME: &str = "vibe://terminal-output";
const TERMINAL_EXIT_EVENT_NAME: &str = "vibe://terminal-exit";
const REPOVERGE_MANAGED_EXCLUDE_BEGIN: &str = "# >>> repoverge managed ignore patterns >>>";
const REPOVERGE_MANAGED_EXCLUDE_END: &str = "# <<< repoverge managed ignore patterns <<<";
const LEGACY_MANAGED_EXCLUDE_BEGIN: &str = "# >>> vibe-coding managed ignore patterns >>>";
const LEGACY_MANAGED_EXCLUDE_END: &str = "# <<< vibe-coding managed ignore patterns <<<";
const APP_SUPPORT_DIR_NAME: &str = "Repoverge";
const DB_FILE_NAME: &str = "repoverge.db";
const ATTACHMENTS_DIR_NAME: &str = "chat-attachments";
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
const APP_HOME_DIR_NAME: &str = ".repoverge";
const LEGACY_APP_SUPPORT_DIR_NAME: &str = "Vibe Coding";
const LEGACY_DB_FILE_NAME: &str = "vibe-coding.db";
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
const LEGACY_APP_HOME_DIR_NAME: &str = ".vibe-coding";
const SKILL_SOURCE_PROJECT_CLAUDE: &str = "project_claude";
const SKILL_SOURCE_PROJECT_CODEX: &str = "project_codex";
const SKILL_SOURCE_PROJECT_GEMINI: &str = "project_gemini";
const SKILL_SOURCE_PROJECT_AGENTS: &str = "project_agents";
const SKILL_SOURCE_GLOBAL_CLAUDE: &str = "global_claude";
const SKILL_SOURCE_GLOBAL_CODEX: &str = "global_codex";
const SKILL_SOURCE_GLOBAL_CODEX_SYSTEM: &str = "global_codex_system";
const SKILL_SOURCE_GLOBAL_GEMINI: &str = "global_gemini";
const SKILL_SOURCE_GLOBAL_AGENTS: &str = "global_agents";

#[derive(Debug, Serialize)]
pub struct BackendCommandError {
    pub message: String,
    pub code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub payload: Option<Value>,
}

impl BackendCommandError {
    fn new(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            code: None,
            payload: None,
        }
    }

    fn with_code(message: impl Into<String>, code: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            code: Some(code.into()),
            payload: None,
        }
    }

    fn with_payload(message: impl Into<String>, code: impl Into<String>, payload: Value) -> Self {
        Self {
            message: message.into(),
            code: Some(code.into()),
            payload: Some(payload),
        }
    }
}

impl From<rusqlite::Error> for BackendCommandError {
    fn from(value: rusqlite::Error) -> Self {
        Self::new(value.to_string())
    }
}

impl From<std::io::Error> for BackendCommandError {
    fn from(value: std::io::Error) -> Self {
        Self::new(value.to_string())
    }
}

type CommandResult<T> = Result<T, BackendCommandError>;

fn copy_text_with_command(program: &str, args: &[&str], text: &str) -> CommandResult<()> {
    let mut child = Command::new(program)
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()?;

    if let Some(mut stdin) = child.stdin.take() {
        stdin.write_all(text.as_bytes())?;
    }

    let output = child.wait_with_output()?;
    if output.status.success() {
        return Ok(());
    }

    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    Err(BackendCommandError::new(if stderr.is_empty() {
        format!("{program} 写入剪贴板失败")
    } else {
        stderr
    }))
}

fn copy_text_to_system_clipboard(text: &str) -> CommandResult<()> {
    #[cfg(target_os = "macos")]
    {
        return copy_text_with_command("/usr/bin/pbcopy", &[], text);
    }

    #[cfg(target_os = "windows")]
    {
        return copy_text_with_command(
            "powershell",
            &[
                "-NoProfile",
                "-Command",
                "Set-Clipboard -Value ([Console]::In.ReadToEnd())",
            ],
            text,
        );
    }

    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    {
        let candidates: [(&str, &[&str]); 3] = [
            ("wl-copy", &[]),
            ("xclip", &["-selection", "clipboard"]),
            ("xsel", &["--clipboard", "--input"]),
        ];

        let mut last_error = String::new();
        for (program, args) in candidates {
            match copy_text_with_command(program, args, text) {
                Ok(()) => return Ok(()),
                Err(error) => last_error = error.message,
            }
        }

        return Err(BackendCommandError::new(if last_error.is_empty() {
            "当前系统没有可用的剪贴板命令"
        } else {
            last_error.as_str()
        }));
    }
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "snake_case")]
pub struct AppGitSettings {
    branch_prefix: String,
    delete_task_branch_on_delete: bool,
    delete_local_branch_after_merge: bool,
    git_ignore_patterns: Vec<String>,
    bypass_git_hooks: bool,
    auto_generate_commit_message: bool,
    use_custom_commit_prompt: bool,
    custom_commit_prompt: String,
    auto_generate_pr_description: bool,
    use_custom_pr_prompt: bool,
    custom_pr_prompt: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub struct SettingsPayload {
    git: AppGitSettings,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "snake_case")]
pub struct Project {
    id: String,
    name: String,
    description: String,
    directory: String,
    default_agent: String,
    preferred_editor: String,
    custom_editor: String,
    created_at: String,
    updated_at: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub struct ProjectListItem {
    #[serde(flatten)]
    project: Project,
    task_count: i64,
    running_count: i64,
    completed_count: i64,
    failed_count: i64,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct CreateProjectInput {
    name: String,
    description: String,
    directory: String,
    default_agent: String,
    preferred_editor: String,
    custom_editor: String,
    initialize_git: Option<bool>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "snake_case")]
pub struct Task {
    id: String,
    project_id: String,
    title: String,
    prompt: String,
    agent_type: String,
    status: String,
    execution_mode: String,
    permission_mode: String,
    model: String,
    use_plan: bool,
    use_worktree: bool,
    attachments: Vec<String>,
    output: String,
    target_branch: Option<String>,
    worktree_branch: Option<String>,
    worktree_path: Option<String>,
    created_at: String,
    started_at: Option<String>,
    completed_at: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct CreateTaskInput {
    project_id: String,
    title: String,
    prompt: String,
    base_branch: Option<String>,
    target_branch: Option<String>,
    agent_type: Option<String>,
    execution_mode: Option<String>,
    permission_mode: Option<String>,
    model: Option<String>,
    use_plan: Option<bool>,
    use_worktree: Option<bool>,
    attachments: Option<Vec<String>>,
    auto_initialize_repo: Option<bool>,
}

#[derive(Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub struct UpdateTaskInput {
    action: Option<String>,
    status: Option<String>,
    title: Option<String>,
    prompt: Option<String>,
    agent_type: Option<String>,
    execution_mode: Option<String>,
    permission_mode: Option<String>,
    model: Option<String>,
    use_plan: Option<bool>,
    use_worktree: Option<bool>,
    base_branch: Option<String>,
    target_branch: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct ChatMessage {
    id: String,
    task_id: String,
    role: String,
    content: String,
    created_at: String,
    meta: Option<Value>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct MessageCursor {
    created_at: String,
    id: String,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct MessageListInput {
    task_id: String,
    limit: Option<i64>,
    before_created_at: Option<String>,
    before_id: Option<String>,
    after_created_at: Option<String>,
    after_id: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub struct MessageListResponse {
    messages: Vec<ChatMessage>,
    has_more: bool,
    cursors: MessageListCursors,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub struct MessageListCursors {
    oldest: Option<MessageCursor>,
    newest: Option<MessageCursor>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub struct ScannedRepo {
    name: String,
    directory: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub struct RepoValidationResult {
    valid: bool,
    error: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub struct ProjectFileSearchItem {
    name: String,
    path: String,
    kind: String,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "snake_case")]
pub struct SkillSearchItem {
    name: String,
    path: String,
    source: String,
    description: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub struct FileTreeItem {
    name: String,
    path: String,
    kind: String,
    size: Option<u64>,
    modified_at: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub struct FileListResponse {
    root_name: String,
    root_path: String,
    path: String,
    items: Vec<FileTreeItem>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub struct FileReadResponse {
    path: String,
    size: u64,
    extension: String,
    mime_type: String,
    preview_kind: String,
    binary: bool,
    truncated: bool,
    content: Option<String>,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "snake_case")]
pub struct GitFile {
    status: String,
    path: String,
    added_lines: usize,
    removed_lines: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub struct GitCommitInfo {
    hash: String,
    message: String,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "snake_case")]
pub struct GitBranchInfo {
    name: String,
    upstream: String,
    is_current: bool,
    last_commit_unix: Option<i64>,
    scope: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub struct GitStatusPayload {
    current_branch: String,
    base_branch: String,
    merge_in_progress: bool,
    short_stat: String,
    committed_files: Vec<GitFile>,
    working_files: Vec<GitFile>,
    staged_files: Vec<GitFile>,
    commits: Vec<GitCommitInfo>,
    recent_branches: Vec<GitBranchInfo>,
    local_branches: Vec<GitBranchInfo>,
    remote_branches: Vec<GitBranchInfo>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub struct GitSuggestions {
    commit_message: String,
    pr_title: String,
    pr_body: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub struct GitBranchesPayload {
    current_branch: String,
    recent_branches: Vec<GitBranchInfo>,
    local_branches: Vec<GitBranchInfo>,
    remote_branches: Vec<GitBranchInfo>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct GitStatusInput {
    directory: String,
    target_branch: Option<String>,
    task_id: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct GitDiffInput {
    directory: String,
    section: String,
    file: Option<String>,
    ref_field: Option<String>,
    target_branch: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct GitDiffResponse {
    diff: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct GitSuggestionsInput {
    directory: String,
    task_id: String,
    target_branch: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct GitActionInput {
    directory: String,
    action: String,
    file: Option<String>,
    message: Option<String>,
    branch: Option<String>,
    scope: Option<String>,
    task_id: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct OpenFolderInput {
    directory: String,
    path: Option<String>,
    reveal: Option<bool>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct OpenEditorInput {
    directory: String,
    editor: String,
    custom_editor: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct SearchFilesInput {
    directory: String,
    query: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct SearchSkillsInput {
    directory: String,
    query: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct ReadSkillFileInput {
    directory: String,
    path: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct SkillAgentLinkInput {
    directory: String,
    path: String,
    agent_type: String,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "snake_case")]
pub struct SkillAgentLinkStatus {
    agent_type: String,
    enabled: bool,
    mode: String,
    target_path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    source_path: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct ListFilesInput {
    directory: String,
    path: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct ReadFileInput {
    directory: String,
    path: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct TerminalExecuteInput {
    command: String,
    cwd: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub struct TerminalExecuteResponse {
    cwd: String,
    output: String,
    exit_code: Option<i32>,
    error: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct TerminalCompleteInput {
    line: String,
    cwd: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub struct TerminalCompleteResponse {
    line: String,
    suggestions: Vec<String>,
    truncated: bool,
    error: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct TerminalSpawnInput {
    terminal_id: String,
    cwd: String,
    initial_command: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub struct TerminalSpawnResponse {
    terminal_id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct TerminalWriteInput {
    terminal_id: String,
    data: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct TerminalResizeInput {
    terminal_id: String,
    cols: u16,
    rows: u16,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct TerminalKillInput {
    terminal_id: String,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "snake_case")]
pub struct TerminalOutputEvent {
    terminal_id: String,
    data: String,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "snake_case")]
pub struct TerminalExitEvent {
    terminal_id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct ServiceControlInput {
    directory: String,
    command: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub struct ServiceStatusResponse {
    directory: String,
    command: String,
    status: String,
    pid: Option<u32>,
    started_at: Option<String>,
    exit_code: Option<i32>,
    output: String,
    updated_at: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct UploadChatAttachmentInput {
    name: String,
    mime_type: Option<String>,
    base64: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub struct UploadedChatAttachment {
    path: String,
    name: String,
    mime_type: String,
    size: u64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct ChatAttachmentAssetInput {
    path: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub struct ChatAttachmentAssetPayload {
    data_url: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct SendChatMessageInput {
    task_id: String,
    message: Option<String>,
    agent_type: Option<String>,
    model: Option<String>,
    permission_mode: Option<String>,
    use_plan: Option<bool>,
    cwd: Option<String>,
    attachments: Option<Vec<String>>,
    attachment_meta: Option<Vec<Value>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct RespondRuntimePermissionInput {
    task_id: String,
    request_id: String,
    action: String,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct RuntimeTerminalCommand {
    id: String,
    command: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    description: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    stdout: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    stderr: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    exit_code: Option<i32>,
    status: String,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct RuntimeFileChange {
    id: String,
    tool: String,
    file_path: String,
    summary: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    old_text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    new_text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    added_lines: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    removed_lines: Option<u64>,
    status: String,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct RuntimeChatEvent {
    id: String,
    kind: String,
    title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    summary: Option<String>,
    status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    command_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    file_change_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    detail: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    output: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    tool_call_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    parent_tool_call_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    tool_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    tool_kind: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    source: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct RuntimeStats {
    duration_ms: u64,
    estimated_tokens: u64,
    tokens_per_second: f64,
}

#[derive(Debug, Serialize, Clone)]
#[serde(tag = "type", rename_all = "snake_case")]
enum RuntimeStreamEventData {
    Thinking { text: String },
    Delta { text: String },
    Progress { text: String },
    Command { command: RuntimeTerminalCommand },
    CommandResult { command: RuntimeTerminalCommand },
    File { file_change: RuntimeFileChange },
    FileResult { file_change: RuntimeFileChange },
    Timeline { event: RuntimeChatEvent },
    Error { text: String },
    Done { interrupted: bool },
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct RuntimeStreamEventPayload {
    task_id: String,
    assistant_message_id: String,
    seq: u64,
    event: RuntimeStreamEventData,
}

struct AssistantRuntimeState {
    raw_stdout: String,
    raw_stderr: String,
    content: String,
    thinking: String,
    progress: Vec<String>,
    commands: Vec<RuntimeTerminalCommand>,
    file_changes: Vec<RuntimeFileChange>,
    events: Vec<RuntimeChatEvent>,
    last_codex_message: String,
    has_claude_text_deltas: bool,
    has_claude_thinking_deltas: bool,
    active_codex_message_item_id: Option<String>,
    codex_message_delta_item_ids: HashSet<String>,
    codex_reasoning_delta_item_ids: HashSet<String>,
    started_at: Instant,
    next_event_seq: u64,
    active_text_event_id: Option<String>,
    stream_seq: u64,
    task_id: String,
    assistant_message_id: String,
    app_handle: AppHandle,
}

#[derive(Debug, Clone)]
struct AppliedSkillInfo {
    name: String,
    path: String,
    source: String,
    description: Option<String>,
}

#[derive(Debug, Clone)]
struct SkillPromptInjection {
    prompt: String,
    applied_skills: Vec<AppliedSkillInfo>,
}

impl AssistantRuntimeState {
    fn new(task_id: String, assistant_message_id: String, app_handle: AppHandle) -> Self {
        Self {
            raw_stdout: String::new(),
            raw_stderr: String::new(),
            content: String::new(),
            thinking: String::new(),
            progress: Vec::new(),
            commands: Vec::new(),
            file_changes: Vec::new(),
            events: Vec::new(),
            last_codex_message: String::new(),
            has_claude_text_deltas: false,
            has_claude_thinking_deltas: false,
            active_codex_message_item_id: None,
            codex_message_delta_item_ids: HashSet::new(),
            codex_reasoning_delta_item_ids: HashSet::new(),
            started_at: Instant::now(),
            next_event_seq: 0,
            active_text_event_id: None,
            stream_seq: 0,
            task_id,
            assistant_message_id,
            app_handle,
        }
    }
}

type SharedRuntimeState = Arc<Mutex<AssistantRuntimeState>>;
type SharedChild = Arc<Mutex<Child>>;
type SharedCodexStdin = Arc<Mutex<ChildStdin>>;

#[derive(Debug, Clone)]
struct PendingRuntimePermissionRequest {
    request_id: String,
    approve_payload: Option<Value>,
    deny_payload: Option<Value>,
}

#[derive(Clone)]
struct ActiveCodexAppServerControl {
    stdin: SharedCodexStdin,
    state: SharedRuntimeState,
    pending_permissions: HashMap<String, PendingRuntimePermissionRequest>,
}
type SharedServiceProcess = Arc<Mutex<ServiceProcessState>>;
type SharedTerminalSession = Arc<Mutex<TerminalSession>>;

#[derive(Debug)]
struct ServiceProcessState {
    directory: String,
    command: String,
    status: String,
    child: SharedChild,
    pid: u32,
    started_at: String,
    updated_at: String,
    exit_code: Option<i32>,
    output: String,
}

struct TerminalSession {
    write_tx: mpsc::Sender<Vec<u8>>,
    master: Box<dyn MasterPty + Send>,
    child: Box<dyn portable_pty::Child + Send>,
}

static RUNNING_TASKS: LazyLock<Mutex<HashMap<String, SharedChild>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));
static ACTIVE_CODEX_APP_SERVER_CONTROLS: LazyLock<Mutex<HashMap<String, ActiveCodexAppServerControl>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));
static REVIEW_STOP_REQUESTED: LazyLock<Mutex<HashSet<String>>> =
    LazyLock::new(|| Mutex::new(HashSet::new()));
static SERVICE_PROCESSES: LazyLock<Mutex<HashMap<String, SharedServiceProcess>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));
static TERMINAL_SESSIONS: LazyLock<Mutex<HashMap<String, SharedTerminalSession>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

fn now_iso() -> String {
    Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

fn prefer_legacy_path_if_needed(primary: PathBuf, legacy: PathBuf) -> PathBuf {
    if primary.exists() || !legacy.exists() {
        primary
    } else {
        legacy
    }
}

fn stable_db_path() -> CommandResult<PathBuf> {
    let home = home_dir().ok_or_else(|| BackendCommandError::new("无法解析用户目录"))?;
    #[cfg(target_os = "macos")]
    {
        return Ok(prefer_legacy_path_if_needed(
            home
                .join("Library")
                .join("Application Support")
                .join(APP_SUPPORT_DIR_NAME)
                .join(DB_FILE_NAME),
            home
            .join("Library")
            .join("Application Support")
            .join(LEGACY_APP_SUPPORT_DIR_NAME)
            .join(LEGACY_DB_FILE_NAME),
        ));
    }

    #[cfg(target_os = "windows")]
    {
        if let Ok(app_data) = std::env::var("APPDATA") {
            let app_data = PathBuf::from(app_data);
            return Ok(prefer_legacy_path_if_needed(
                app_data.join(APP_SUPPORT_DIR_NAME).join(DB_FILE_NAME),
                app_data
                    .join(LEGACY_APP_SUPPORT_DIR_NAME)
                    .join(LEGACY_DB_FILE_NAME),
            ));
        }
        return Ok(prefer_legacy_path_if_needed(
            home
                .join("AppData")
                .join("Roaming")
                .join(APP_SUPPORT_DIR_NAME)
                .join(DB_FILE_NAME),
            home
                .join("AppData")
                .join("Roaming")
                .join(LEGACY_APP_SUPPORT_DIR_NAME)
                .join(LEGACY_DB_FILE_NAME),
        ));
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        Ok(prefer_legacy_path_if_needed(
            home.join(APP_HOME_DIR_NAME).join(DB_FILE_NAME),
            home.join(LEGACY_APP_HOME_DIR_NAME).join(LEGACY_DB_FILE_NAME),
        ))
    }
}

fn open_db() -> CommandResult<Connection> {
    let db_path = stable_db_path()?;
    if let Some(parent) = db_path.parent() {
        fs::create_dir_all(parent)?;
    }

    let conn = Connection::open(db_path)?;
    conn.pragma_update(None, "journal_mode", "WAL")?;
    conn.pragma_update(None, "busy_timeout", 5000i64)?;
    conn.pragma_update(None, "foreign_keys", "ON")?;
    ensure_schema(&conn)?;
    Ok(conn)
}

fn table_columns(conn: &Connection, table: &str) -> CommandResult<HashSet<String>> {
    let mut stmt = conn.prepare(&format!("PRAGMA table_info({table})"))?;
    let rows = stmt.query_map([], |row| row.get::<_, String>(1))?;
    let mut columns = HashSet::new();
    for column in rows {
        columns.insert(column?);
    }
    Ok(columns)
}

fn register_task_process(task_id: &str, child: SharedChild) {
    if let Ok(mut map) = RUNNING_TASKS.lock() {
        map.insert(task_id.to_string(), child);
    }
}

fn register_active_codex_app_server_control(
    task_id: &str,
    stdin: SharedCodexStdin,
    state: SharedRuntimeState,
) {
    if let Ok(mut controls) = ACTIVE_CODEX_APP_SERVER_CONTROLS.lock() {
        controls.insert(
            task_id.to_string(),
            ActiveCodexAppServerControl {
                stdin,
                state,
                pending_permissions: HashMap::new(),
            },
        );
    }
}

fn unregister_active_codex_app_server_control(task_id: &str) {
    if let Ok(mut controls) = ACTIVE_CODEX_APP_SERVER_CONTROLS.lock() {
        controls.remove(task_id);
    }
}

fn remember_runtime_permission_request(
    task_id: &str,
    request_id: &str,
    approve_payload: Option<Value>,
    deny_payload: Option<Value>,
) {
    if let Ok(mut controls) = ACTIVE_CODEX_APP_SERVER_CONTROLS.lock() {
        if let Some(control) = controls.get_mut(task_id) {
            control.pending_permissions.insert(
                request_id.to_string(),
                PendingRuntimePermissionRequest {
                    request_id: request_id.to_string(),
                    approve_payload,
                    deny_payload,
                },
            );
        }
    }
}

fn take_runtime_permission_request(
    task_id: &str,
    request_id: &str,
) -> Option<(SharedCodexStdin, SharedRuntimeState, PendingRuntimePermissionRequest)> {
    let mut controls = ACTIVE_CODEX_APP_SERVER_CONTROLS.lock().ok()?;
    let control = controls.get_mut(task_id)?;
    let pending = control.pending_permissions.remove(request_id)?;
    Some((control.stdin.clone(), control.state.clone(), pending))
}

fn unregister_task_process(task_id: &str) {
    if let Ok(mut map) = RUNNING_TASKS.lock() {
        map.remove(task_id);
    }
}

fn request_task_review_stop(task_id: &str) -> bool {
    let child = RUNNING_TASKS
        .lock()
        .ok()
        .and_then(|map| map.get(task_id).cloned());
    let Some(child) = child else {
        return false;
    };

    if let Ok(mut set) = REVIEW_STOP_REQUESTED.lock() {
        set.insert(task_id.to_string());
    }

    if let Ok(mut proc) = child.lock() {
        #[cfg(unix)]
        {
            let process_group_id = proc.id() as i32;
            if process_group_id > 0 {
                let _ = unsafe { libc::killpg(process_group_id, libc::SIGKILL) };
            }
        }
        let _ = proc.kill();
    }
    true
}

fn consume_review_stop(task_id: &str) -> bool {
    REVIEW_STOP_REQUESTED
        .lock()
        .ok()
        .map(|mut set| set.remove(task_id))
        .unwrap_or(false)
}

fn is_review_stop_requested(task_id: &str) -> bool {
    REVIEW_STOP_REQUESTED
        .lock()
        .ok()
        .map(|set| set.contains(task_id))
        .unwrap_or(false)
}

fn wait_for_child_exit(child: &SharedChild) -> std::io::Result<Option<i32>> {
    loop {
        {
            let mut process = child.lock().map_err(|_| {
                std::io::Error::new(std::io::ErrorKind::Other, "process lock poisoned")
            })?;
            if let Some(status) = process.try_wait()? {
                return Ok(status.code());
            }
        }
        thread::sleep(Duration::from_millis(120));
    }
}

fn service_status_from_state(state: &ServiceProcessState) -> ServiceStatusResponse {
    ServiceStatusResponse {
        directory: state.directory.clone(),
        command: state.command.clone(),
        status: state.status.clone(),
        pid: Some(state.pid),
        started_at: Some(state.started_at.clone()),
        exit_code: state.exit_code,
        output: state.output.clone(),
        updated_at: state.updated_at.clone(),
    }
}

fn snapshot_service_status(service: &SharedServiceProcess) -> ServiceStatusResponse {
    service
        .lock()
        .map(|state| service_status_from_state(&state))
        .unwrap_or_else(|_| ServiceStatusResponse {
            directory: String::new(),
            command: String::new(),
            status: "error".to_string(),
            pid: None,
            started_at: None,
            exit_code: None,
            output: "服务状态读取失败".to_string(),
            updated_at: now_iso(),
        })
}

fn empty_service_status(directory: String) -> ServiceStatusResponse {
    ServiceStatusResponse {
        directory,
        command: String::new(),
        status: "idle".to_string(),
        pid: None,
        started_at: None,
        exit_code: None,
        output: String::new(),
        updated_at: now_iso(),
    }
}

fn trim_service_output_tail(value: &str) -> String {
    if value.len() <= SERVICE_OUTPUT_LIMIT {
        value.to_string()
    } else {
        let mut start = value.len() - SERVICE_OUTPUT_LIMIT;
        while start < value.len() && !value.is_char_boundary(start) {
            start += 1;
        }
        format!("[output truncated]\n{}", &value[start..])
    }
}

fn append_service_output(service: &SharedServiceProcess, chunk: &str) {
    if chunk.is_empty() {
        return;
    }
    if let Ok(mut state) = service.lock() {
        state.output.push_str(chunk);
        state.output = trim_service_output_tail(&state.output);
        state.updated_at = now_iso();
    }
}

fn update_service_exit_state(service: &SharedServiceProcess, exit_code: Option<i32>) {
    if let Ok(mut state) = service.lock() {
        state.status = "stopped".to_string();
        state.exit_code = exit_code;
        state.updated_at = now_iso();
    }
}

fn spawn_service_reader<R>(service: SharedServiceProcess, reader: R)
where
    R: Read + Send + 'static,
{
    thread::spawn(move || {
        let mut reader = BufReader::new(reader);
        let mut buffer = String::new();
        loop {
            buffer.clear();
            match reader.read_line(&mut buffer) {
                Ok(0) => break,
                Ok(_) => append_service_output(&service, &buffer),
                Err(error) => {
                    append_service_output(&service, &format!("\n[log read error] {error}\n"));
                    break;
                }
            }
        }
    });
}

fn stop_shared_child(child: &SharedChild) {
    if let Ok(mut proc) = child.lock() {
        #[cfg(unix)]
        {
            let process_group_id = proc.id() as i32;
            if process_group_id > 0 {
                let _ = unsafe { libc::killpg(process_group_id, libc::SIGKILL) };
            }
        }
        let _ = proc.kill();
    }
}

fn get_service_process(directory: &str) -> Option<SharedServiceProcess> {
    SERVICE_PROCESSES
        .lock()
        .ok()
        .and_then(|map| map.get(directory).cloned())
}

fn get_terminal_session(terminal_id: &str) -> Option<SharedTerminalSession> {
    TERMINAL_SESSIONS
        .lock()
        .ok()
        .and_then(|map| map.get(terminal_id).cloned())
}

fn remove_terminal_session(terminal_id: &str) -> Option<SharedTerminalSession> {
    TERMINAL_SESSIONS
        .lock()
        .ok()
        .and_then(|mut map| map.remove(terminal_id))
}

fn resolve_terminal_shell() -> String {
    #[cfg(target_os = "windows")]
    {
        if let Ok(shell) = std::env::var("SHELL") {
            let trimmed = shell.trim();
            if !trimmed.is_empty() {
                return trimmed.to_string();
            }
        }
        if let Ok(comspec) = std::env::var("COMSPEC") {
            let trimmed = comspec.trim();
            if !trimmed.is_empty() {
                return trimmed.to_string();
            }
        }
        "cmd.exe".to_string()
    }

    #[cfg(not(target_os = "windows"))]
    {
        if let Ok(shell) = std::env::var("SHELL") {
            let trimmed = shell.trim();
            if !trimmed.is_empty() {
                return trimmed.to_string();
            }
        }
        for candidate in ["/bin/zsh", "/bin/bash", "/bin/sh"] {
            if Path::new(candidate).exists() {
                return candidate.to_string();
            }
        }
        "/bin/sh".to_string()
    }
}

fn configure_terminal_spawn_command(cmd: &mut CommandBuilder, initial_command: Option<&str>) {
    #[cfg(target_os = "windows")]
    {
        cmd.env("PYTHONUTF8", "1");
        cmd.env("PYTHONIOENCODING", "utf-8");

        if let Some(command) = initial_command {
            cmd.env("VIBE_TERMINAL_CMD", command);
            cmd.args(["/D", "/S", "/C", "%VIBE_TERMINAL_CMD%"]);
        } else {
            cmd.args(["/D"]);
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        cmd.env("TERM", "xterm-256color");
        cmd.env("COLORTERM", "truecolor");
        cmd.env("TERM_PROGRAM", "repoverge");
        if let Some(command) = initial_command {
            cmd.env("VIBE_TERMINAL_CMD", command);
            cmd.args(["-l", "-i", "-c", "eval \"$VIBE_TERMINAL_CMD\""]);
        } else {
            cmd.args(["-l", "-i"]);
        }
    }
}

fn emit_terminal_output(app: &AppHandle, terminal_id: &str, data: String) {
    let _ = app.emit(
        TERMINAL_OUTPUT_EVENT_NAME,
        TerminalOutputEvent {
            terminal_id: terminal_id.to_string(),
            data,
        },
    );
}

fn emit_terminal_exit(app: &AppHandle, terminal_id: &str) {
    let _ = app.emit(
        TERMINAL_EXIT_EVENT_NAME,
        TerminalExitEvent {
            terminal_id: terminal_id.to_string(),
        },
    );
}

fn resolve_attachment_dir() -> CommandResult<PathBuf> {
    let home = home_dir().ok_or_else(|| BackendCommandError::new("无法解析用户目录"))?;
    #[cfg(target_os = "macos")]
    {
        return Ok(prefer_legacy_path_if_needed(
            home
                .join("Library")
                .join("Application Support")
                .join(APP_SUPPORT_DIR_NAME)
                .join(ATTACHMENTS_DIR_NAME),
            home
            .join("Library")
            .join("Application Support")
            .join(LEGACY_APP_SUPPORT_DIR_NAME)
            .join(ATTACHMENTS_DIR_NAME),
        ));
    }

    #[cfg(target_os = "windows")]
    {
        if let Ok(app_data) = std::env::var("APPDATA") {
            let app_data = PathBuf::from(app_data);
            return Ok(prefer_legacy_path_if_needed(
                app_data.join(APP_SUPPORT_DIR_NAME).join(ATTACHMENTS_DIR_NAME),
                app_data
                    .join(LEGACY_APP_SUPPORT_DIR_NAME)
                    .join(ATTACHMENTS_DIR_NAME),
            ));
        }
        return Ok(prefer_legacy_path_if_needed(
            home
                .join("AppData")
                .join("Roaming")
                .join(APP_SUPPORT_DIR_NAME)
                .join(ATTACHMENTS_DIR_NAME),
            home
                .join("AppData")
                .join("Roaming")
                .join(LEGACY_APP_SUPPORT_DIR_NAME)
                .join(ATTACHMENTS_DIR_NAME),
        ));
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        Ok(prefer_legacy_path_if_needed(
            home.join(APP_HOME_DIR_NAME).join(ATTACHMENTS_DIR_NAME),
            home.join(LEGACY_APP_HOME_DIR_NAME).join(ATTACHMENTS_DIR_NAME),
        ))
    }
}

fn sanitize_extension(ext: &str) -> Option<String> {
    let clean = ext
        .trim_start_matches('.')
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric())
        .collect::<String>()
        .to_lowercase();
    if clean.is_empty() {
        None
    } else {
        Some(clean)
    }
}

fn extension_from_mime_type(mime_type: &str) -> &'static str {
    match mime_type {
        "image/png" => "png",
        "image/jpeg" => "jpg",
        "image/webp" => "webp",
        "image/gif" => "gif",
        "image/bmp" => "bmp",
        "image/avif" => "avif",
        "application/pdf" => "pdf",
        "text/plain" => "txt",
        "application/json" => "json",
        _ => "bin",
    }
}

fn mime_type_from_extension(extension: &str) -> &'static str {
    match extension {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "bmp" => "image/bmp",
        "avif" => "image/avif",
        "svg" => "image/svg+xml",
        "pdf" => "application/pdf",
        "txt" => "text/plain",
        "json" => "application/json",
        _ => "application/octet-stream",
    }
}

fn sanitize_base_name(name: &str) -> String {
    let stem = Path::new(name)
        .file_stem()
        .and_then(|value| value.to_str())
        .unwrap_or("attachment");
    let safe = stem
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | '-') {
                ch
            } else {
                '-'
            }
        })
        .collect::<String>()
        .trim_matches('-')
        .to_string();
    safe.if_empty_then("attachment")
}

fn build_attachment_meta_from_paths(paths: &[String]) -> Option<String> {
    let attachments = paths
        .iter()
        .filter_map(|raw_path| {
            let trimmed = raw_path.trim();
            if trimmed.is_empty() {
                return None;
            }

            let path = PathBuf::from(trimmed);
            let name = path
                .file_name()
                .and_then(|value| value.to_str())
                .filter(|value| !value.trim().is_empty())
                .unwrap_or(trimmed)
                .to_string();
            let extension = path
                .extension()
                .and_then(|value| value.to_str())
                .and_then(sanitize_extension)
                .unwrap_or_else(|| "bin".to_string());
            let mime_type = mime_type_from_extension(&extension).to_string();
            let size = fs::metadata(&path).ok().map(|meta| meta.len()).unwrap_or(0);

            Some(json!({
                "path": trimmed,
                "name": name,
                "mimeType": mime_type,
                "size": size,
            }))
        })
        .collect::<Vec<_>>();

    if attachments.is_empty() {
        None
    } else {
        Some(json!({ "attachments": attachments }).to_string())
    }
}

fn get_agent_session(
    conn: &Connection,
    task_id: &str,
) -> CommandResult<Option<(String, String, Option<String>)>> {
    conn.prepare(
        "SELECT agent_type, provider_session_id, workspace_root FROM agent_sessions WHERE task_id = ? LIMIT 1",
    )?
    .query_row([task_id], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, Option<String>>(2)?,
        ))
    })
    .optional()
    .map_err(Into::into)
}

fn get_reusable_agent_session(
    conn: &Connection,
    task_id: &str,
    agent_type: &str,
    workspace_root: &str,
) -> CommandResult<Option<String>> {
    let session = get_agent_session(conn, task_id)?;
    Ok(session.and_then(
        |(stored_agent_type, provider_session_id, stored_workspace_root)| {
            if stored_agent_type != agent_type {
                return None;
            }
            if stored_workspace_root.as_deref().unwrap_or_default() != workspace_root {
                return None;
            }
            Some(provider_session_id)
        },
    ))
}

fn upsert_agent_session(
    conn: &Connection,
    task_id: &str,
    agent_type: &str,
    provider_session_id: &str,
    workspace_root: Option<&str>,
) -> CommandResult<()> {
    let now = now_iso();
    let existing = get_agent_session(conn, task_id)?;
    if existing.is_some() {
        conn.execute(
            "UPDATE agent_sessions SET agent_type = ?, provider_session_id = ?, workspace_root = ?, updated_at = ? WHERE task_id = ?",
            params![agent_type, provider_session_id, workspace_root, now, task_id],
        )?;
        return Ok(());
    }

    conn.execute(
        "INSERT INTO agent_sessions (id, task_id, agent_type, provider_session_id, workspace_root, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        params![
            Uuid::new_v4().to_string(),
            task_id,
            agent_type,
            provider_session_id,
            workspace_root,
            now,
            now
        ],
    )?;
    Ok(())
}

fn sanitize_output(text: &str) -> String {
    text.replace('\r', "").replace('\0', "")
}

fn strip_ansi_sequences(text: &str) -> String {
    let mut result = String::with_capacity(text.len());
    let chars: Vec<char> = text.chars().collect();
    let mut index = 0;

    while index < chars.len() {
        if chars[index] == '\u{1b}' {
            index += 1;
            if index < chars.len() && chars[index] == '[' {
                index += 1;
                while index < chars.len() {
                    let ch = chars[index];
                    index += 1;
                    if ('@'..='~').contains(&ch) {
                        break;
                    }
                }
                continue;
            }
            continue;
        }

        result.push(chars[index]);
        index += 1;
    }

    result
}

fn trim_preview(text: &str, limit: usize) -> String {
    if text.chars().count() <= limit {
        text.to_string()
    } else {
        let mut trimmed = text.chars().take(limit).collect::<String>();
        trimmed.push('…');
        trimmed
    }
}

fn strip_markdown(text: &str) -> String {
    text.replace('`', " ")
        .replace('*', " ")
        .replace('_', " ")
        .replace('#', " ")
        .replace('>', " ")
        .replace('[', " ")
        .replace(']', " ")
        .replace('(', " ")
        .replace(')', " ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .trim()
        .to_string()
}

fn first_meaningful_line(text: &str) -> String {
    text.lines()
        .map(str::trim)
        .find(|line| !line.is_empty() && !line.to_lowercase().starts_with("commit:"))
        .unwrap_or("")
        .to_string()
}

fn ensure_schema(conn: &Connection) -> CommandResult<()> {
    conn.execute_batch(
        "
        CREATE TABLE IF NOT EXISTS projects (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          description TEXT DEFAULT '',
          directory TEXT NOT NULL,
          default_agent TEXT DEFAULT 'claude-code',
          preferred_editor TEXT DEFAULT 'vscode',
          custom_editor TEXT DEFAULT '',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS tasks (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          title TEXT NOT NULL,
          prompt TEXT NOT NULL,
          agent_type TEXT DEFAULT 'claude-code',
          status TEXT DEFAULT 'pending',
          execution_mode TEXT DEFAULT 'sequential',
          permission_mode TEXT DEFAULT 'default',
          model TEXT DEFAULT 'sonnet',
          use_plan INTEGER DEFAULT 0,
          use_worktree INTEGER DEFAULT 0,
          output TEXT DEFAULT '',
          attachments TEXT DEFAULT '[]',
          target_branch TEXT,
          worktree_branch TEXT,
          worktree_path TEXT,
          created_at TEXT NOT NULL,
          started_at TEXT,
          completed_at TEXT
        );
        CREATE TABLE IF NOT EXISTS messages (
          id TEXT PRIMARY KEY,
          task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
          role TEXT NOT NULL DEFAULT 'user',
          content TEXT NOT NULL,
          meta TEXT,
          created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS app_meta (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS agent_sessions (
          id TEXT PRIMARY KEY,
          task_id TEXT NOT NULL UNIQUE REFERENCES tasks(id) ON DELETE CASCADE,
          agent_type TEXT NOT NULL,
          provider_session_id TEXT NOT NULL,
          workspace_root TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_projects_updated_at ON projects(updated_at DESC);
        CREATE INDEX IF NOT EXISTS idx_tasks_created_at ON tasks(created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_tasks_project_created_at ON tasks(project_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_tasks_project_status_created_at ON tasks(project_id, status, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_messages_task_created_id ON messages(task_id, created_at ASC, id ASC);
        CREATE INDEX IF NOT EXISTS idx_agent_sessions_workspace_root ON agent_sessions(workspace_root);
        ",
    )?;

    let project_cols = table_columns(conn, "projects")?;
    if !project_cols.contains("preferred_editor") {
        conn.execute(
            "ALTER TABLE projects ADD COLUMN preferred_editor TEXT DEFAULT 'vscode'",
            [],
        )?;
    }
    if !project_cols.contains("custom_editor") {
        conn.execute(
            "ALTER TABLE projects ADD COLUMN custom_editor TEXT DEFAULT ''",
            [],
        )?;
    }

    let task_cols = table_columns(conn, "tasks")?;
    if !task_cols.contains("permission_mode") {
        conn.execute(
            "ALTER TABLE tasks ADD COLUMN permission_mode TEXT DEFAULT 'default'",
            [],
        )?;
    }
    if !task_cols.contains("model") {
        conn.execute(
            "ALTER TABLE tasks ADD COLUMN model TEXT DEFAULT 'sonnet'",
            [],
        )?;
    }
    if !task_cols.contains("use_plan") {
        conn.execute(
            "ALTER TABLE tasks ADD COLUMN use_plan INTEGER DEFAULT 0",
            [],
        )?;
    }
    if !task_cols.contains("use_worktree") {
        conn.execute(
            "ALTER TABLE tasks ADD COLUMN use_worktree INTEGER DEFAULT 0",
            [],
        )?;
    }
    if !task_cols.contains("attachments") {
        conn.execute(
            "ALTER TABLE tasks ADD COLUMN attachments TEXT DEFAULT '[]'",
            [],
        )?;
    }
    if !task_cols.contains("target_branch") {
        conn.execute("ALTER TABLE tasks ADD COLUMN target_branch TEXT", [])?;
    }
    if !task_cols.contains("worktree_path") {
        conn.execute("ALTER TABLE tasks ADD COLUMN worktree_path TEXT", [])?;
    }

    let message_cols = table_columns(conn, "messages")?;
    if !message_cols.contains("meta") {
        conn.execute("ALTER TABLE messages ADD COLUMN meta TEXT", [])?;
    }

    let session_cols = table_columns(conn, "agent_sessions")?;
    if !session_cols.is_empty() {
        if !session_cols.contains("workspace_root") {
            conn.execute(
                "ALTER TABLE agent_sessions ADD COLUMN workspace_root TEXT",
                [],
            )?;
        }
        if !session_cols.contains("updated_at") {
            conn.execute("ALTER TABLE agent_sessions ADD COLUMN updated_at TEXT", [])?;
        }
    }
    Ok(())
}

fn parse_json_array(value: &str) -> Vec<String> {
    serde_json::from_str::<Vec<String>>(value).unwrap_or_default()
}

fn parse_json_value(value: Option<String>) -> Option<Value> {
    value.and_then(|raw| {
        if raw.trim().is_empty() {
            None
        } else {
            serde_json::from_str::<Value>(&raw).ok()
        }
    })
}

fn row_to_project(row: &rusqlite::Row<'_>) -> rusqlite::Result<Project> {
    Ok(Project {
        id: row.get("id")?,
        name: row.get("name")?,
        description: row.get("description")?,
        directory: row.get("directory")?,
        default_agent: row.get("default_agent")?,
        preferred_editor: row.get("preferred_editor")?,
        custom_editor: row.get("custom_editor")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
    })
}

fn row_to_task(row: &rusqlite::Row<'_>) -> rusqlite::Result<Task> {
    let attachments: String = row.get("attachments")?;
    Ok(Task {
        id: row.get("id")?,
        project_id: row.get("project_id")?,
        title: row.get("title")?,
        prompt: row.get("prompt")?,
        agent_type: row.get("agent_type")?,
        status: row.get("status")?,
        execution_mode: row.get("execution_mode")?,
        permission_mode: row.get("permission_mode")?,
        model: row.get("model")?,
        use_plan: row.get::<_, i64>("use_plan")? != 0,
        use_worktree: row.get::<_, i64>("use_worktree")? != 0,
        attachments: parse_json_array(&attachments),
        output: row.get("output")?,
        target_branch: row.get("target_branch")?,
        worktree_branch: row.get("worktree_branch")?,
        worktree_path: row.get("worktree_path")?,
        created_at: row.get("created_at")?,
        started_at: row.get("started_at")?,
        completed_at: row.get("completed_at")?,
    })
}

fn task_select_sql() -> &'static str {
    "
    SELECT
      id,
      project_id,
      title,
      prompt,
      agent_type,
      status,
      execution_mode,
      permission_mode,
      model,
      use_plan,
      use_worktree,
      attachments,
      output,
      target_branch,
      worktree_branch,
      worktree_path,
      created_at,
      started_at,
      completed_at
    FROM tasks
    "
}

fn get_task_by_id(conn: &Connection, task_id: &str) -> CommandResult<Task> {
    conn.prepare(&format!("{} WHERE id = ?", task_select_sql()))?
        .query_row([task_id], row_to_task)
        .optional()?
        .ok_or_else(|| BackendCommandError::new("任务不存在"))
}

fn get_project_by_id(conn: &Connection, project_id: &str) -> CommandResult<Project> {
    conn.prepare("SELECT * FROM projects WHERE id = ?")?
        .query_row([project_id], row_to_project)
        .optional()?
        .ok_or_else(|| BackendCommandError::new("项目不存在"))
}

fn default_git_settings() -> AppGitSettings {
    AppGitSettings {
        branch_prefix: "task".into(),
        delete_task_branch_on_delete: true,
        delete_local_branch_after_merge: false,
        git_ignore_patterns: default_git_ignore_patterns(),
        bypass_git_hooks: false,
        auto_generate_commit_message: true,
        use_custom_commit_prompt: false,
        custom_commit_prompt: String::new(),
        auto_generate_pr_description: true,
        use_custom_pr_prompt: false,
        custom_pr_prompt: String::new(),
    }
}

fn default_git_ignore_patterns() -> Vec<String> {
    [
        ".vibe-runtime/",
        "logs/",
        "log/",
        "*.log",
        "*.log.*",
        "npm-debug.log*",
        "yarn-debug.log*",
        "pnpm-debug.log*",
        "*.pid",
        "*.pid.lock",
    ]
    .into_iter()
    .map(String::from)
    .collect()
}

fn normalize_git_ignore_patterns(values: Vec<String>) -> Vec<String> {
    let mut normalized = Vec::new();
    let mut seen = HashSet::new();

    for value in values {
        let trimmed = value.trim().replace('\\', "/");
        if trimmed.is_empty() {
            continue;
        }
        if seen.insert(trimmed.clone()) {
            normalized.push(trimmed);
        }
    }

    normalized
}

fn normalize_branch_prefix(value: &str) -> String {
    let cleaned = value
        .trim()
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | '/' | '-') {
                ch
            } else {
                '-'
            }
        })
        .collect::<String>();

    cleaned
        .split('/')
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join("/")
        .trim_matches('-')
        .to_string()
        .chars()
        .collect::<String>()
        .if_empty_then("task")
}

trait StringExt {
    fn if_empty_then(self, fallback: &str) -> String;
}

impl StringExt for String {
    fn if_empty_then(self, fallback: &str) -> String {
        if self.trim().is_empty() {
            fallback.to_string()
        } else {
            self
        }
    }
}

fn normalize_git_settings(value: Option<Value>) -> AppGitSettings {
    let mut current = default_git_settings();
    let Some(Value::Object(map)) = value else {
        return current;
    };

    if let Some(Value::String(branch_prefix)) =
        map.get("branchPrefix").or_else(|| map.get("branch_prefix"))
    {
        current.branch_prefix = normalize_branch_prefix(branch_prefix);
    }
    if let Some(Value::Bool(v)) = map
        .get("deleteTaskBranchOnDelete")
        .or_else(|| map.get("delete_task_branch_on_delete"))
    {
        current.delete_task_branch_on_delete = *v;
    }
    if let Some(Value::Bool(v)) = map
        .get("deleteLocalBranchAfterMerge")
        .or_else(|| map.get("delete_local_branch_after_merge"))
    {
        current.delete_local_branch_after_merge = *v;
    }
    if let Some(Value::Array(values)) = map
        .get("gitIgnorePatterns")
        .or_else(|| map.get("git_ignore_patterns"))
    {
        current.git_ignore_patterns = normalize_git_ignore_patterns(
            values
                .iter()
                .filter_map(|item| item.as_str().map(ToString::to_string))
                .collect::<Vec<_>>(),
        );
    }
    if let Some(Value::Bool(v)) = map
        .get("bypassGitHooks")
        .or_else(|| map.get("bypass_git_hooks"))
    {
        current.bypass_git_hooks = *v;
    }
    if let Some(Value::Bool(v)) = map
        .get("autoGenerateCommitMessage")
        .or_else(|| map.get("auto_generate_commit_message"))
    {
        current.auto_generate_commit_message = *v;
    }
    if let Some(Value::Bool(v)) = map
        .get("useCustomCommitPrompt")
        .or_else(|| map.get("use_custom_commit_prompt"))
    {
        current.use_custom_commit_prompt = *v;
    }
    if let Some(Value::String(v)) = map
        .get("customCommitPrompt")
        .or_else(|| map.get("custom_commit_prompt"))
    {
        current.custom_commit_prompt = v.clone();
    }
    if let Some(Value::Bool(v)) = map
        .get("autoGeneratePrDescription")
        .or_else(|| map.get("auto_generate_pr_description"))
    {
        current.auto_generate_pr_description = *v;
    }
    if let Some(Value::Bool(v)) = map
        .get("useCustomPrPrompt")
        .or_else(|| map.get("use_custom_pr_prompt"))
    {
        current.use_custom_pr_prompt = *v;
    }
    if let Some(Value::String(v)) = map
        .get("customPrPrompt")
        .or_else(|| map.get("custom_pr_prompt"))
    {
        current.custom_pr_prompt = v.clone();
    }
    current
}

fn read_git_settings(conn: &Connection) -> CommandResult<AppGitSettings> {
    let raw: Option<String> = conn
        .prepare("SELECT value FROM app_meta WHERE key = ?")?
        .query_row([GIT_SETTINGS_KEY], |row| row.get(0))
        .optional()?;
    let value = raw.and_then(|text| serde_json::from_str::<Value>(&text).ok());
    Ok(normalize_git_settings(value))
}

fn save_git_settings(conn: &Connection, value: Option<Value>) -> CommandResult<AppGitSettings> {
    let normalized = normalize_git_settings(value);
    conn.execute(
        "
        INSERT INTO app_meta (key, value, updated_at)
        VALUES (?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
        ",
        params![
            GIT_SETTINGS_KEY,
            serde_json::to_string(&normalized).unwrap_or_default(),
            now_iso()
        ],
    )?;
    Ok(normalized)
}

fn resolve_git_dir(directory: &str) -> CommandResult<Option<PathBuf>> {
    let git_path = Path::new(directory).join(".git");
    if git_path.is_dir() {
        return Ok(Some(git_path));
    }
    if !git_path.is_file() {
        return Ok(None);
    }

    let content = fs::read_to_string(&git_path)?;
    let Some(raw_git_dir) = content
        .lines()
        .find_map(|line| line.trim().strip_prefix("gitdir:").map(str::trim))
    else {
        return Ok(None);
    };

    let resolved = if Path::new(raw_git_dir).is_absolute() {
        PathBuf::from(raw_git_dir)
    } else {
        git_path
            .parent()
            .unwrap_or_else(|| Path::new(directory))
            .join(raw_git_dir)
    };
    Ok(Some(resolved))
}

fn sync_git_ignore_settings_for_directory(
    directory: &str,
    settings: &AppGitSettings,
) -> CommandResult<Option<PathBuf>> {
    let Some(git_dir) = resolve_git_dir(directory)? else {
        return Ok(None);
    };

    let exclude_path = git_dir.join("info").join("exclude");
    if let Some(parent) = exclude_path.parent() {
        fs::create_dir_all(parent)?;
    }

    let current_content = fs::read_to_string(&exclude_path).unwrap_or_default();
    let mut preserved_lines = Vec::new();
    let mut inside_managed_block = false;

    for line in current_content.lines() {
        let trimmed = line.trim();
        if trimmed == REPOVERGE_MANAGED_EXCLUDE_BEGIN || trimmed == LEGACY_MANAGED_EXCLUDE_BEGIN {
            inside_managed_block = true;
            continue;
        }
        if trimmed == REPOVERGE_MANAGED_EXCLUDE_END || trimmed == LEGACY_MANAGED_EXCLUDE_END {
            inside_managed_block = false;
            continue;
        }
        if !inside_managed_block {
            preserved_lines.push(line.to_string());
        }
    }

    let managed_patterns = normalize_git_ignore_patterns(settings.git_ignore_patterns.clone());
    let mut next_content = preserved_lines
        .join("\n")
        .trim_end_matches('\n')
        .to_string();

    if !managed_patterns.is_empty() {
        if !next_content.trim().is_empty() {
            next_content.push_str("\n\n");
        }
        next_content.push_str(REPOVERGE_MANAGED_EXCLUDE_BEGIN);
        next_content.push('\n');
        next_content.push_str("# Managed from Repoverge Git settings.");
        next_content.push('\n');
        for pattern in managed_patterns {
            next_content.push_str(&pattern);
            next_content.push('\n');
        }
        next_content.push_str(REPOVERGE_MANAGED_EXCLUDE_END);
        next_content.push('\n');
    } else if !next_content.is_empty() {
        next_content.push('\n');
    }

    if next_content != current_content {
        fs::write(&exclude_path, next_content)?;
    }

    Ok(Some(exclude_path))
}

fn ensure_directory_exists(directory: &str) -> CommandResult<()> {
    let path = Path::new(directory);
    if path.exists() {
        if !path.is_dir() {
            return Err(BackendCommandError::new("目标路径不是目录"));
        }
        return Ok(());
    }
    fs::create_dir_all(path)?;
    Ok(())
}

fn collect_child_bin_dirs(root: &Path) -> Vec<PathBuf> {
    let Ok(entries) = fs::read_dir(root) else {
        return Vec::new();
    };

    let mut dirs = entries
        .flatten()
        .map(|entry| entry.path().join("bin"))
        .filter(|path| path.is_dir())
        .collect::<Vec<_>>();
    dirs.sort();
    dirs.reverse();
    dirs
}

fn default_extra_path_entries() -> Vec<PathBuf> {
    let mut entries = Vec::new();

    #[cfg(not(windows))]
    {
        entries.push(PathBuf::from("/opt/homebrew/bin"));
        entries.push(PathBuf::from("/opt/homebrew/sbin"));
        entries.push(PathBuf::from("/usr/local/bin"));
        entries.push(PathBuf::from("/usr/local/sbin"));
        entries.push(PathBuf::from("/usr/bin"));
        entries.push(PathBuf::from("/bin"));
        entries.push(PathBuf::from("/usr/sbin"));
        entries.push(PathBuf::from("/sbin"));
    }

    if let Some(home) = home_dir() {
        entries.push(home.join(".local/bin"));
        entries.push(home.join(".cargo/bin"));
        entries.push(home.join(".npm-global/bin"));
        entries.push(home.join(".volta/bin"));
        entries.push(home.join(".asdf/shims"));
        entries.push(home.join(".bun/bin"));
        entries.push(home.join("Library/pnpm"));
        entries.extend(collect_child_bin_dirs(&home.join(".nvm/versions/node")));
    }

    entries
}

fn merged_path_entries() -> Vec<PathBuf> {
    let mut entries = Vec::new();
    let mut seen = HashSet::new();

    for path in std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default()) {
        if seen.insert(path.clone()) {
            entries.push(path);
        }
    }

    for path in default_extra_path_entries() {
        if seen.insert(path.clone()) {
            entries.push(path);
        }
    }

    entries
}

fn merged_path_env() -> OsString {
    std::env::join_paths(merged_path_entries())
        .unwrap_or_else(|_| std::env::var_os("PATH").unwrap_or_default())
}

fn find_executable_in_paths(program: &str, paths: &[PathBuf]) -> Option<PathBuf> {
    let program_path = Path::new(program);
    if program_path.components().count() > 1 {
        let metadata = fs::metadata(program_path).ok()?;
        if metadata.is_file() && is_executable(&metadata) {
            return Some(program_path.to_path_buf());
        }
        return None;
    }

    #[cfg(windows)]
    let executable_names = {
        let has_extension = program_path.extension().is_some();
        if has_extension {
            vec![program.to_string()]
        } else {
            let pathext = std::env::var_os("PATHEXT")
                .unwrap_or_else(|| OsString::from(".COM;.EXE;.BAT;.CMD"));
            let extensions = pathext
                .to_string_lossy()
                .split(';')
                .filter(|item| !item.is_empty())
                .map(|item| item.to_string())
                .collect::<Vec<_>>();
            let mut names = vec![program.to_string()];
            for extension in extensions {
                names.push(format!("{program}{extension}"));
            }
            names
        }
    };

    #[cfg(not(windows))]
    let executable_names = vec![program.to_string()];

    for folder in paths {
        for executable_name in &executable_names {
            let candidate = folder.join(executable_name);
            let Ok(metadata) = fs::metadata(&candidate) else {
                continue;
            };
            if metadata.is_file() && is_executable(&metadata) {
                return Some(candidate);
            }
        }
    }

    None
}

#[cfg(unix)]
fn shell_escape(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\"'\"'"))
}

#[cfg(unix)]
fn resolve_command_via_login_shell(program: &str) -> Option<PathBuf> {
    let shells = [
        std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".to_string()),
        "/bin/zsh".to_string(),
        "/bin/bash".to_string(),
    ];

    let command = format!(
        "command -v {} 2>/dev/null || which {} 2>/dev/null",
        shell_escape(program),
        shell_escape(program)
    );

    for shell in shells {
        let Ok(output) = Command::new(&shell)
            .arg("-lic")
            .arg(&command)
            .envs(std::env::vars())
            .env("PATH", merged_path_env())
            .output()
        else {
            continue;
        };

        if !output.status.success() {
            continue;
        }

        let stdout = String::from_utf8_lossy(&output.stdout);
        let resolved = stdout
            .lines()
            .rev()
            .map(str::trim)
            .find(|line| !line.is_empty())
            .unwrap_or_default();

        if resolved.is_empty() {
            continue;
        }

        let resolved_path = PathBuf::from(resolved);
        if resolved_path.is_file() {
            return Some(resolved_path);
        }
    }

    None
}

fn resolve_command_path(program: &str) -> String {
    if let Some(path) = find_executable_in_paths(program, &merged_path_entries()) {
        return path.to_string_lossy().to_string();
    }

    #[cfg(unix)]
    if let Some(path) = resolve_command_via_login_shell(program) {
        return path.to_string_lossy().to_string();
    }

    program.to_string()
}

fn find_latest_npx_cache_binary(program: &str) -> Option<PathBuf> {
    if program.trim().is_empty() {
        return None;
    }

    let home = home_dir()?;
    let cache_root = home.join(".npm/_npx");
    let entries = fs::read_dir(cache_root).ok()?;
    let mut candidates = entries
        .flatten()
        .filter_map(|entry| {
            let candidate = entry.path().join("node_modules/.bin").join(program);
            let metadata = fs::metadata(&candidate).ok()?;
            if !metadata.is_file() || !is_executable(&metadata) {
                return None;
            }
            let modified = metadata.modified().unwrap_or(SystemTime::UNIX_EPOCH);
            Some((Reverse(modified), candidate))
        })
        .collect::<Vec<_>>();
    candidates.sort_by_key(|(modified, path)| (modified.clone(), path.clone()));
    candidates.into_iter().next().map(|(_, path)| path)
}

fn resolve_codex_launch(
    prompt: &str,
    permission_mode: &str,
    model: &str,
    resume_session_id: Option<&str>,
) -> (String, Vec<String>) {
    let args = build_codex_args(prompt, permission_mode, model, resume_session_id);
    let resolved_codex = resolve_command_path("codex");
    if resolved_codex != "codex" {
        return (resolved_codex, args);
    }

    if let Some(cached_codex) = find_latest_npx_cache_binary("codex") {
        return (cached_codex.to_string_lossy().to_string(), args);
    }

    let resolved_npx = resolve_command_path("npx");
    if resolved_npx != "npx" {
        let mut npx_args = vec!["-y".to_string(), "@openai/codex".to_string()];
        npx_args.extend(args);
        return (resolved_npx, npx_args);
    }

    ("codex".to_string(), args)
}

fn run_command(program: &str, args: &[&str], cwd: Option<&str>) -> CommandResult<String> {
    let resolved_program = resolve_command_path(program);
    let mut command = Command::new(&resolved_program);
    command.args(args);
    if let Some(cwd) = cwd {
        command.current_dir(cwd);
    }
    command
        .envs(std::env::vars())
        .env("PATH", merged_path_env());
    let output = command.output()?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
        let message = if !stderr.is_empty() {
            stderr
        } else if !stdout.is_empty() {
            stdout
        } else {
            format!("{program} 执行失败")
        };
        return Err(BackendCommandError::new(message));
    }
    Ok(String::from_utf8_lossy(&output.stdout).to_string())
}

fn run_git(directory: &str, args: &[&str]) -> CommandResult<String> {
    run_command("git", args, Some(directory))
}

fn run_git_allow_failure(directory: &str, args: &[&str]) -> String {
    run_git(directory, args).unwrap_or_default()
}

fn ensure_git_repository(directory: &str) -> CommandResult<()> {
    if Path::new(directory).join(".git").exists() {
        Ok(())
    } else {
        Err(BackendCommandError::new("所选目录不是 Git 仓库"))
    }
}

fn ensure_git_identity(directory: &str) -> CommandResult<()> {
    let user_name = run_git_allow_failure(directory, &["config", "--get", "user.name"])
        .trim()
        .to_string();
    if user_name.is_empty() {
        run_git(directory, &["config", "user.name", "Repoverge"])?;
    }

    let user_email = run_git_allow_failure(directory, &["config", "--get", "user.email"])
        .trim()
        .to_string();
    if user_email.is_empty() {
        run_git(
            directory,
            &["config", "user.email", "noreply@repoverge.local"],
        )?;
    }
    Ok(())
}

fn initialize_git_repo_with_initial_commit(directory: &str) -> CommandResult<()> {
    run_git(directory, &["init", "-b", "main"])?;
    ensure_git_identity(directory)?;
    run_git(directory, &["add", "-A"])?;
    run_git(
        directory,
        &["commit", "--allow-empty", "-m", "Initial commit"],
    )?;
    Ok(())
}

fn repo_has_head_commit(directory: &str) -> bool {
    run_git(directory, &["rev-parse", "--verify", "HEAD"]).is_ok()
}

fn slugify(value: &str, max_len: usize) -> String {
    let mut out = String::new();
    let mut prev_dash = false;
    for ch in value.chars().flat_map(|ch| ch.to_lowercase()) {
        let allowed = ch.is_ascii_alphanumeric() || ('\u{4e00}'..='\u{9fff}').contains(&ch);
        if allowed {
            out.push(ch);
            prev_dash = false;
        } else if !prev_dash {
            out.push('-');
            prev_dash = true;
        }
        if out.len() >= max_len {
            break;
        }
    }
    out.trim_matches('-').to_string().if_empty_then("task")
}

fn worktree_root(project_directory: &str) -> PathBuf {
    let path = Path::new(project_directory);
    let base = path
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("project")
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | '-') {
                ch
            } else {
                '-'
            }
        })
        .collect::<String>();
    path.parent()
        .unwrap_or_else(|| Path::new(project_directory))
        .join(format!(".{base}-worktrees"))
}

fn build_task_worktree_branch(task_title: &str, task_id: &str, branch_prefix: &str) -> String {
    format!(
        "{}/{}-{}",
        normalize_branch_prefix(branch_prefix),
        slugify(task_title, 32),
        &task_id[..8]
    )
}

fn build_task_worktree_path(project_directory: &str, task_title: &str, task_id: &str) -> PathBuf {
    worktree_root(project_directory).join(format!("{}-{}", slugify(task_title, 32), &task_id[..8]))
}

fn create_task_worktree(
    project_directory: &str,
    task_title: &str,
    task_id: &str,
    base_branch: Option<&str>,
    settings: &AppGitSettings,
) -> CommandResult<(String, String)> {
    let branch = build_task_worktree_branch(task_title, task_id, &settings.branch_prefix);
    let worktree_path = build_task_worktree_path(project_directory, task_title, task_id);
    if worktree_path.exists() {
        return Err(BackendCommandError::new(
            "任务工作树目录已存在，请删除后重试",
        ));
    }
    fs::create_dir_all(worktree_root(project_directory))?;
    let worktree_path_string = worktree_path.to_string_lossy().to_string();
    let start_point = base_branch.unwrap_or("HEAD");
    run_git(
        project_directory,
        &[
            "worktree",
            "add",
            "-b",
            &branch,
            &worktree_path_string,
            start_point,
        ],
    )?;
    Ok((branch, worktree_path_string))
}

fn remove_task_worktree(
    project_directory: &str,
    worktree_path: Option<&str>,
    branch: Option<&str>,
    settings: &AppGitSettings,
) {
    if let Some(worktree_path) = worktree_path {
        let _ = run_git(
            project_directory,
            &["worktree", "remove", "--force", worktree_path],
        );
    }
    if settings.delete_task_branch_on_delete {
        if let Some(branch) = branch {
            let _ = run_git(project_directory, &["branch", "-D", branch]);
        }
    }
}

fn get_agent_defaults(agent_type: Option<&str>) -> (&'static str, &'static str) {
    match agent_type.unwrap_or("claude-code") {
        "codex-cli" => ("workspace-write", "gpt-5.4"),
        "gemini-cli" => ("default", "auto"),
        _ => ("acceptEdits", "sonnet"),
    }
}

fn build_codex_args(
    prompt: &str,
    permission_mode: &str,
    model: &str,
    resume_session_id: Option<&str>,
) -> Vec<String> {
    let mut args = Vec::new();
    if !model.trim().is_empty() {
        args.push("-m".to_string());
        args.push(model.to_string());
    }

    match permission_mode {
        "read-only" => {
            args.push("-a".to_string());
            args.push("never".to_string());
            args.push("-s".to_string());
            args.push("read-only".to_string());
        }
        "danger-full-access" => {
            args.push("--dangerously-bypass-approvals-and-sandbox".to_string());
        }
        _ => {
            args.push("--full-auto".to_string());
        }
    }

    args.push("exec".to_string());
    if let Some(session_id) = resume_session_id {
        args.push("resume".to_string());
        args.push("--json".to_string());
        args.push("--skip-git-repo-check".to_string());
        args.push(session_id.to_string());
    } else {
        args.push("--json".to_string());
        args.push("--skip-git-repo-check".to_string());
    }
    args.push(prompt.to_string());
    args
}

fn codex_app_server_approval_policy(_permission_mode: &str) -> &'static str {
    "never"
}

fn codex_app_server_sandbox_mode(permission_mode: &str) -> &'static str {
    match permission_mode {
        "read-only" => "read-only",
        "danger-full-access" => "danger-full-access",
        _ => "workspace-write",
    }
}

fn app_server_error_message(value: &Value) -> String {
    value
        .get("error")
        .and_then(|error| error.get("message"))
        .and_then(Value::as_str)
        .map(ToString::to_string)
        .or_else(|| {
            value
                .get("message")
                .and_then(Value::as_str)
                .map(ToString::to_string)
        })
        .unwrap_or_else(|| "Codex app-server 请求失败".to_string())
}

fn send_codex_app_server_request(
    stdin: &mut impl Write,
    id: u64,
    method: &str,
    params: Value,
) -> CommandResult<()> {
    let payload = json!({
        "id": id,
        "method": method,
        "params": params,
    });
    writeln!(stdin, "{payload}")?;
    stdin.flush()?;
    Ok(())
}

fn send_codex_app_server_payload(stdin: &mut impl Write, payload: &Value) -> CommandResult<()> {
    writeln!(stdin, "{payload}")?;
    stdin.flush()?;
    Ok(())
}

fn status_from_codex_command_status(status: &str) -> String {
    match status {
        "completed" => "completed".to_string(),
        "failed" | "declined" => "error".to_string(),
        _ => "pending".to_string(),
    }
}

fn status_from_codex_file_status(status: &str) -> String {
    match status {
        "completed" => "completed".to_string(),
        "failed" | "declined" => "error".to_string(),
        _ => "pending".to_string(),
    }
}

fn append_codex_agent_message_delta(state: &mut AssistantRuntimeState, item_id: &str, delta: &str) {
    if delta.is_empty() {
        return;
    }

    let is_new_item = state.active_codex_message_item_id.as_deref() != Some(item_id);
    if is_new_item {
        if !state.content.is_empty() {
            state.content.push_str("\n\n");
            append_text_event(state, "\n\n", false);
        }
        state.last_codex_message.clear();
        state.active_codex_message_item_id = Some(item_id.to_string());
    }

    state
        .codex_message_delta_item_ids
        .insert(item_id.to_string());
    state.last_codex_message.push_str(delta);
    state.content.push_str(delta);
    append_text_event(state, delta, false);
}

fn extract_codex_app_server_file_change_entries(item: &Value) -> Vec<(String, String, String)> {
    let base_id = item
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or("file-change");
    let changes = item
        .get("changes")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();

    if changes.is_empty() {
        return vec![(
            base_id.to_string(),
            "文件".to_string(),
            "修改文件".to_string(),
        )];
    }

    changes
        .into_iter()
        .enumerate()
        .map(|(index, entry)| {
            let suffix = if index == 0 {
                base_id.to_string()
            } else {
                format!("{base_id}:{index}")
            };
            let file_path = entry
                .get("path")
                .and_then(Value::as_str)
                .unwrap_or("文件")
                .to_string();
            let summary = entry
                .get("kind")
                .and_then(Value::as_str)
                .unwrap_or("修改文件")
                .to_string();
            (suffix, file_path, summary)
        })
        .collect()
}

fn handle_codex_app_server_notification(
    workspace_root: &str,
    notification: &Value,
    state: &SharedRuntimeState,
) -> CommandResult<Option<bool>> {
    let method = notification
        .get("method")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let params = notification.get("params").cloned().unwrap_or(Value::Null);
    let codeg_style_methods = [
        "content_delta",
        "contentDelta",
        "tool_call",
        "toolCall",
        "tool_call_update",
        "toolCallUpdate",
        "permission_request",
        "permissionRequest",
        "turn_complete",
        "turnComplete",
        "status_changed",
        "statusChanged",
    ];

    if codeg_style_methods.contains(&method) {
        let mut snapshot = state
            .lock()
            .map_err(|_| BackendCommandError::new("assistant state lock poisoned"))?;
        let handled = handle_acp_style_runtime_event(&mut snapshot, method, &params, "codex-cli");
        return Ok(
            if handled && matches!(method, "turn_complete" | "turnComplete") {
                Some(true)
            } else {
                None
            },
        );
    }

    if let Some((event_type, payload)) = extract_acp_style_event(&params) {
        let mut snapshot = state
            .lock()
            .map_err(|_| BackendCommandError::new("assistant state lock poisoned"))?;
        let handled =
            handle_acp_style_runtime_event(&mut snapshot, &event_type, &payload, "codex-cli");
        return Ok(
            if handled && matches!(event_type.as_str(), "turn_complete" | "turnComplete") {
                Some(true)
            } else {
                None
            },
        );
    }

    match method {
        "item/agentMessage/delta" => {
            let item_id = params
                .get("itemId")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let delta = params
                .get("delta")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let mut snapshot = state
                .lock()
                .map_err(|_| BackendCommandError::new("assistant state lock poisoned"))?;
            append_codex_agent_message_delta(&mut snapshot, item_id, delta);
        }
        "item/reasoning/textDelta" | "item/reasoning/summaryTextDelta" => {
            let item_id = params
                .get("itemId")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let delta = params
                .get("delta")
                .and_then(Value::as_str)
                .unwrap_or_default();
            if !delta.is_empty() {
                let mut snapshot = state
                    .lock()
                    .map_err(|_| BackendCommandError::new("assistant state lock poisoned"))?;
                snapshot
                    .codex_reasoning_delta_item_ids
                    .insert(item_id.to_string());
                snapshot.thinking.push_str(delta);
                emit_runtime_stream_event(
                    &mut snapshot,
                    RuntimeStreamEventData::Thinking {
                        text: delta.to_string(),
                    },
                );
                sync_thinking_event(&mut snapshot);
            }
        }
        "item/started" => {
            let item = params.get("item").cloned().unwrap_or(Value::Null);
            let item_type = item.get("type").and_then(Value::as_str).unwrap_or_default();
            let mut snapshot = state
                .lock()
                .map_err(|_| BackendCommandError::new("assistant state lock poisoned"))?;

            match item_type {
                "commandExecution" => {
                    break_active_text_event(&mut snapshot);
                    let command_id = item
                        .get("id")
                        .and_then(Value::as_str)
                        .map(ToString::to_string)
                        .unwrap_or_else(|| next_runtime_event_id(&mut snapshot, "command"));
                    let command = item
                        .get("command")
                        .and_then(Value::as_str)
                        .unwrap_or("命令");
                    upsert_runtime_command(
                        &mut snapshot,
                        RuntimeTerminalCommand {
                            id: command_id.clone(),
                            command: command.to_string(),
                            description: Some("终端执行".to_string()),
                            stdout: None,
                            stderr: None,
                            exit_code: None,
                            status: "pending".to_string(),
                        },
                    );
                    upsert_runtime_event(
                        &mut snapshot,
                        RuntimeChatEvent {
                            id: format!("command-{command_id}"),
                            kind: "command".to_string(),
                            title: "终端执行".to_string(),
                            summary: Some(command.to_string()),
                            status: "pending".to_string(),
                            command_id: Some(command_id),
                            file_change_id: None,
                            text: None,
                            detail: None,
                            output: None,
                            tool_call_id: None,
                            parent_tool_call_id: None,
                            tool_name: None,
                            tool_kind: None,
                            source: None,
                        },
                    );
                    push_progress_event(&mut snapshot, &format!("执行命令: {command}"));
                }
                "fileChange" => {
                    break_active_text_event(&mut snapshot);
                    for (file_change_id, file_path, summary) in
                        extract_codex_app_server_file_change_entries(&item)
                    {
                        upsert_runtime_file_change(
                            &mut snapshot,
                            RuntimeFileChange {
                                id: file_change_id.clone(),
                                tool: "codex-file-change".to_string(),
                                file_path: file_path.clone(),
                                summary: summary.clone(),
                                old_text: preview_file_text(workspace_root, &file_path),
                                new_text: None,
                                added_lines: None,
                                removed_lines: None,
                                status: "pending".to_string(),
                            },
                        );
                        upsert_runtime_event(
                            &mut snapshot,
                            RuntimeChatEvent {
                                id: format!("file-{file_change_id}"),
                                kind: "file".to_string(),
                                title: file_path.clone(),
                                summary: Some(summary),
                                status: "pending".to_string(),
                                command_id: None,
                                file_change_id: Some(file_change_id),
                                text: None,
                                detail: None,
                                output: None,
                                tool_call_id: None,
                                parent_tool_call_id: None,
                                tool_name: None,
                                tool_kind: None,
                                source: None,
                            },
                        );
                        push_progress_event(&mut snapshot, &format!("修改文件: {file_path}"));
                    }
                }
                _ => {
                    let _ = try_upsert_generic_tool_event(
                        &mut snapshot,
                        &item,
                        "pending",
                        "codex-cli",
                        &[
                            "agentMessage",
                            "reasoning",
                            "plan",
                            "commandExecution",
                            "fileChange",
                        ],
                    );
                }
            }
        }
        "item/commandExecution/outputDelta" => {
            let item_id = params
                .get("itemId")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let delta = params
                .get("delta")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let mut snapshot = state
                .lock()
                .map_err(|_| BackendCommandError::new("assistant state lock poisoned"))?;
            if let Some(existing) = snapshot
                .commands
                .iter()
                .find(|entry| entry.id == item_id)
                .cloned()
            {
                let next_stdout = format!("{}{}", existing.stdout.unwrap_or_default(), delta);
                upsert_runtime_command(
                    &mut snapshot,
                    RuntimeTerminalCommand {
                        stdout: Some(next_stdout),
                        ..existing
                    },
                );
            }
        }
        "item/completed" => {
            let item = params.get("item").cloned().unwrap_or(Value::Null);
            let item_type = item.get("type").and_then(Value::as_str).unwrap_or_default();
            let mut snapshot = state
                .lock()
                .map_err(|_| BackendCommandError::new("assistant state lock poisoned"))?;

            match item_type {
                "agentMessage" => {
                    let item_id = item.get("id").and_then(Value::as_str).unwrap_or_default();
                    let text = item.get("text").and_then(Value::as_str).unwrap_or_default();
                    snapshot.last_codex_message = text.to_string();
                    if !snapshot.codex_message_delta_item_ids.contains(item_id) && !text.is_empty()
                    {
                        append_codex_agent_message_delta(&mut snapshot, item_id, text);
                        break_active_text_event(&mut snapshot);
                    }
                }
                "reasoning" => {
                    let item_id = item.get("id").and_then(Value::as_str).unwrap_or_default();
                    if !snapshot.codex_reasoning_delta_item_ids.contains(item_id) {
                        let mut combined = Vec::new();
                        if let Some(summary) = item.get("summary").and_then(Value::as_array) {
                            combined.extend(
                                summary
                                    .iter()
                                    .filter_map(Value::as_str)
                                    .map(ToString::to_string),
                            );
                        }
                        if let Some(content) = item.get("content").and_then(Value::as_array) {
                            combined.extend(
                                content
                                    .iter()
                                    .filter_map(Value::as_str)
                                    .map(ToString::to_string),
                            );
                        }
                        if !combined.is_empty() {
                            let text = combined.join("\n");
                            snapshot.thinking.push_str(&text);
                            emit_runtime_stream_event(
                                &mut snapshot,
                                RuntimeStreamEventData::Thinking { text },
                            );
                            sync_thinking_event(&mut snapshot);
                        }
                    }
                }
                "commandExecution" => {
                    break_active_text_event(&mut snapshot);
                    let command_id = item
                        .get("id")
                        .and_then(Value::as_str)
                        .unwrap_or_default()
                        .to_string();
                    let command = item
                        .get("command")
                        .and_then(Value::as_str)
                        .unwrap_or("命令");
                    let aggregated_output = item
                        .get("aggregatedOutput")
                        .and_then(Value::as_str)
                        .map(ToString::to_string);
                    let exit_code = item
                        .get("exitCode")
                        .and_then(Value::as_i64)
                        .map(|value| value as i32);
                    let status = status_from_codex_command_status(
                        item.get("status")
                            .and_then(Value::as_str)
                            .unwrap_or("completed"),
                    );
                    upsert_runtime_command(
                        &mut snapshot,
                        RuntimeTerminalCommand {
                            id: command_id.clone(),
                            command: command.to_string(),
                            description: Some("终端执行".to_string()),
                            stdout: aggregated_output,
                            stderr: None,
                            exit_code,
                            status: status.clone(),
                        },
                    );
                    upsert_runtime_event(
                        &mut snapshot,
                        RuntimeChatEvent {
                            id: format!("command-{command_id}"),
                            kind: "command".to_string(),
                            title: "终端执行".to_string(),
                            summary: Some(command.to_string()),
                            status,
                            command_id: Some(command_id),
                            file_change_id: None,
                            text: None,
                            detail: None,
                            output: None,
                            tool_call_id: None,
                            parent_tool_call_id: None,
                            tool_name: None,
                            tool_kind: None,
                            source: None,
                        },
                    );
                }
                "fileChange" => {
                    break_active_text_event(&mut snapshot);
                    let status = status_from_codex_file_status(
                        item.get("status")
                            .and_then(Value::as_str)
                            .unwrap_or("completed"),
                    );
                    for (file_change_id, file_path, summary) in
                        extract_codex_app_server_file_change_entries(&item)
                    {
                        let old_text = snapshot
                            .file_changes
                            .iter()
                            .find(|entry| entry.id == file_change_id)
                            .and_then(|entry| entry.old_text.clone());
                        let counts = get_runtime_file_change_counts(workspace_root, &file_path);
                        upsert_runtime_file_change(
                            &mut snapshot,
                            RuntimeFileChange {
                                id: file_change_id.clone(),
                                tool: "codex-file-change".to_string(),
                                file_path: file_path.clone(),
                                summary: summary.clone(),
                                old_text,
                                new_text: preview_file_text(workspace_root, &file_path),
                                added_lines: counts.map(|(added_lines, _)| added_lines),
                                removed_lines: counts.map(|(_, removed_lines)| removed_lines),
                                status: status.clone(),
                            },
                        );
                        upsert_runtime_event(
                            &mut snapshot,
                            RuntimeChatEvent {
                                id: format!("file-{file_change_id}"),
                                kind: "file".to_string(),
                                title: file_path,
                                summary: Some(summary),
                                status: status.clone(),
                                command_id: None,
                                file_change_id: Some(file_change_id),
                                text: None,
                                detail: None,
                                output: None,
                                tool_call_id: None,
                                parent_tool_call_id: None,
                                tool_name: None,
                                tool_kind: None,
                                source: None,
                            },
                        );
                    }
                }
                "plan" => {
                    if let Some(text) = item.get("text").and_then(Value::as_str) {
                        push_progress_event(&mut snapshot, &format!("计划更新: {text}"));
                    }
                }
                _ => {
                    let _ = try_upsert_generic_tool_event(
                        &mut snapshot,
                        &item,
                        &status_from_tool_event_item(&item, "completed"),
                        "codex-cli",
                        &[
                            "agentMessage",
                            "reasoning",
                            "plan",
                            "commandExecution",
                            "fileChange",
                        ],
                    );
                }
            }
        }
        "item/plan/delta" => {
            if let Some(delta) = params.get("delta").and_then(Value::as_str) {
                let mut snapshot = state
                    .lock()
                    .map_err(|_| BackendCommandError::new("assistant state lock poisoned"))?;
                push_progress_event(&mut snapshot, &format!("计划更新: {delta}"));
            }
        }
        "turn/completed" => {
            let status = params
                .get("turn")
                .and_then(|turn| turn.get("status"))
                .and_then(Value::as_str)
                .unwrap_or("completed");
            let mut snapshot = state
                .lock()
                .map_err(|_| BackendCommandError::new("assistant state lock poisoned"))?;
            let stop_reason = params
                .get("turn")
                .and_then(|turn| turn.get("stopReason").or_else(|| turn.get("stop_reason")))
                .and_then(Value::as_str)
                .unwrap_or(status);
            let completion_payload = serde_json::json!({
                "stop_reason": stop_reason,
                "agent_type": "codex-cli"
            });
            let _ = handle_acp_style_runtime_event(
                &mut snapshot,
                "turn_complete",
                &completion_payload,
                "codex-cli",
            );
            return Ok(Some(status == "completed"));
        }
        "error" => {
            let message = params
                .get("error")
                .and_then(|error| error.get("message"))
                .and_then(Value::as_str)
                .unwrap_or("Codex app-server 返回错误");
            let mut snapshot = state
                .lock()
                .map_err(|_| BackendCommandError::new("assistant state lock poisoned"))?;
            let error_payload =
                serde_json::json!({ "message": message, "agent_type": "codex-cli" });
            let _ =
                handle_acp_style_runtime_event(&mut snapshot, "error", &error_payload, "codex-cli");
        }
        _ => {}
    }

    Ok(None)
}

fn normalize_claude_permission_mode(permission_mode: &str, use_plan: bool) -> String {
    if use_plan {
        return "plan".to_string();
    }
    match permission_mode {
        "approvals" => "default".to_string(),
        "full-auto" => "bypassPermissions".to_string(),
        value if !value.trim().is_empty() => value.to_string(),
        _ => "acceptEdits".to_string(),
    }
}

fn build_claude_args(
    prompt: &str,
    model: &str,
    permission_mode: &str,
    use_plan: bool,
    session_id: Option<&str>,
) -> Vec<String> {
    let mut args = vec![
        "-p".to_string(),
        prompt.to_string(),
        "--output-format".to_string(),
        "stream-json".to_string(),
        "--include-partial-messages".to_string(),
        "--include-hook-events".to_string(),
        "--verbose".to_string(),
    ];

    if !model.trim().is_empty() {
        args.push("--model".to_string());
        args.push(model.to_string());
    }

    args.push("--permission-mode".to_string());
    args.push(normalize_claude_permission_mode(permission_mode, use_plan));

    if let Some(session_id) = session_id {
        args.push("--session-id".to_string());
        args.push(session_id.to_string());
    }
    args
}

fn build_gemini_args(
    prompt: &str,
    model: &str,
    permission_mode: &str,
    resume_session_id: Option<&str>,
) -> Vec<String> {
    let mut args = vec!["-p".to_string(), prompt.to_string()];
    if !model.trim().is_empty() {
        args.push("--model".to_string());
        args.push(model.to_string());
    }
    if let Some(session_id) = resume_session_id {
        args.push("--resume".to_string());
        if session_id != GEMINI_LATEST_SESSION_ID {
            args.push(session_id.to_string());
        }
    }

    match permission_mode {
        "auto-edit" | "auto_edit" => {
            args.push("--approval-mode".to_string());
            args.push("auto_edit".to_string());
        }
        "plan" => {
            args.push("--approval-mode".to_string());
            args.push("plan".to_string());
        }
        "yolo" => {
            args.push("--approval-mode".to_string());
            args.push("yolo".to_string());
        }
        "sandbox" => {
            args.push("--sandbox".to_string());
        }
        _ => {}
    }
    args
}

fn is_codex_protocol_noise_line(line: &str) -> bool {
    let normalized = strip_ansi_sequences(line);
    let normalized = normalized.trim();
    if normalized.is_empty() {
        return true;
    }

    normalized.contains("Reading additional input from stdin")
        || normalized.starts_with("OpenAI Codex v")
        || normalized.starts_with("--------")
        || normalized.starts_with("workdir:")
        || normalized.starts_with("model:")
        || normalized.starts_with("provider:")
        || normalized.starts_with("approval:")
        || normalized.starts_with("sandbox:")
        || normalized.starts_with("reasoning effort:")
        || normalized.starts_with("reasoning summaries:")
        || normalized.starts_with("session id:")
}

fn sanitize_codex_fallback_text(text: &str) -> String {
    text.lines()
        .map(str::trim_end)
        .filter(|line| !is_codex_protocol_noise_line(line))
        .collect::<Vec<_>>()
        .join("\n")
        .trim()
        .to_string()
}

fn preview_file_text(workspace_root: &str, file_path: &str) -> Option<String> {
    if file_path.trim().is_empty() {
        return None;
    }

    let resolved = if Path::new(file_path).is_absolute() {
        PathBuf::from(file_path)
    } else {
        Path::new(workspace_root).join(file_path)
    };

    fs::read_to_string(resolved)
        .ok()
        .map(|text| trim_preview(&text, 2400))
}

fn normalize_git_diff_path(workspace_root: &str, file_path: &str) -> String {
    let trimmed = file_path.trim();
    if trimmed.is_empty() {
        return String::new();
    }

    let path = PathBuf::from(trimmed);
    if path.is_absolute() {
        if let Ok(relative) = path.strip_prefix(workspace_root) {
            let normalized = relative.to_string_lossy().replace('\\', "/");
            if !normalized.trim().is_empty() {
                return normalized;
            }
        }
    }

    trimmed.replace('\\', "/")
}

fn get_runtime_file_change_counts(workspace_root: &str, file_path: &str) -> Option<(u64, u64)> {
    let normalized_path = normalize_git_diff_path(workspace_root, file_path);
    if normalized_path.is_empty() {
        return None;
    }

    let stats = parse_diff_numstat(&run_git_allow_failure(
        workspace_root,
        &["diff", "--numstat", "--", &normalized_path],
    ));

    stats
        .get(&normalized_path)
        .map(|(added_lines, removed_lines)| (*added_lines as u64, *removed_lines as u64))
}

fn next_runtime_event_id(state: &mut AssistantRuntimeState, prefix: &str) -> String {
    state.next_event_seq += 1;
    format!("{prefix}-{}", state.next_event_seq)
}

fn emit_runtime_stream_event(state: &mut AssistantRuntimeState, event: RuntimeStreamEventData) {
    state.stream_seq += 1;
    let payload = RuntimeStreamEventPayload {
        task_id: state.task_id.clone(),
        assistant_message_id: state.assistant_message_id.clone(),
        seq: state.stream_seq,
        event,
    };
    let _ = state.app_handle.emit(RUNTIME_EVENT_NAME, payload);
}

fn push_progress(state: &mut AssistantRuntimeState, text: &str) -> bool {
    let normalized = text.trim();
    if normalized.is_empty() {
        return false;
    }
    if state.progress.last().map(String::as_str) == Some(normalized) {
        return false;
    }
    state.progress.push(normalized.to_string());
    true
}

fn upsert_runtime_command(state: &mut AssistantRuntimeState, command: RuntimeTerminalCommand) {
    let is_completed = command.status != "pending";
    if let Some(existing) = state
        .commands
        .iter_mut()
        .find(|entry| entry.id == command.id)
    {
        *existing = command.clone();
        emit_runtime_stream_event(
            state,
            if is_completed {
                RuntimeStreamEventData::CommandResult { command }
            } else {
                RuntimeStreamEventData::Command { command }
            },
        );
        return;
    }
    state.commands.push(command.clone());
    emit_runtime_stream_event(
        state,
        if is_completed {
            RuntimeStreamEventData::CommandResult { command }
        } else {
            RuntimeStreamEventData::Command { command }
        },
    );
}

fn upsert_runtime_file_change(state: &mut AssistantRuntimeState, file_change: RuntimeFileChange) {
    let is_completed = file_change.status != "pending";
    if let Some(existing) = state
        .file_changes
        .iter_mut()
        .find(|entry| entry.id == file_change.id)
    {
        *existing = file_change.clone();
        emit_runtime_stream_event(
            state,
            if is_completed {
                RuntimeStreamEventData::FileResult { file_change }
            } else {
                RuntimeStreamEventData::File { file_change }
            },
        );
        return;
    }
    state.file_changes.push(file_change.clone());
    emit_runtime_stream_event(
        state,
        if is_completed {
            RuntimeStreamEventData::FileResult { file_change }
        } else {
            RuntimeStreamEventData::File { file_change }
        },
    );
}

fn upsert_runtime_event(state: &mut AssistantRuntimeState, event: RuntimeChatEvent) {
    if let Some(existing) = state.events.iter_mut().find(|entry| entry.id == event.id) {
        *existing = event.clone();
        emit_runtime_stream_event(state, RuntimeStreamEventData::Timeline { event });
        return;
    }
    state.events.push(event.clone());
    emit_runtime_stream_event(state, RuntimeStreamEventData::Timeline { event });
}

fn break_active_text_event(state: &mut AssistantRuntimeState) {
    state.active_text_event_id = None;
}

fn trim_optional_preview(text: impl Into<String>, limit: usize) -> Option<String> {
    let text = text.into();
    let trimmed = text.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trim_preview(trimmed, limit))
    }
}

fn value_to_display_text(value: Option<&Value>, limit: usize) -> Option<String> {
    let value = value?;
    match value {
        Value::Null => None,
        Value::String(text) => trim_optional_preview(text.clone(), limit),
        _ => serde_json::to_string_pretty(value)
            .ok()
            .and_then(|text| trim_optional_preview(text, limit)),
    }
}

fn humanize_tool_kind(kind: &str) -> String {
    let normalized = kind
        .replace(['_', '-'], " ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if normalized.is_empty() {
        "工具调用".to_string()
    } else {
        normalized
    }
}

fn trim_url_token(raw: &str) -> String {
    raw.trim_matches(|ch: char| {
        ch.is_whitespace() || matches!(ch, '"' | '\'' | '`' | ',' | '.' | ';' | ':' | '!' | '?'
            | ')' | ']' | '}' | '>' | '，' | '。' | '；' | '：' | '！' | '？')
    })
    .to_string()
}

fn extract_hosts_from_text(text: &str) -> Vec<String> {
    let mut hosts = Vec::new();
    let mut seen = HashSet::new();

    for token in text.split_whitespace() {
        if !(token.starts_with("http://") || token.starts_with("https://")) {
            continue;
        }
        let normalized = trim_url_token(token);
        let host = normalized
            .trim_start_matches("http://")
            .trim_start_matches("https://")
            .split('/')
            .next()
            .unwrap_or("")
            .trim()
            .trim_start_matches("www.")
            .to_string();
        if host.is_empty() || !seen.insert(host.clone()) {
            continue;
        }
        hosts.push(host);
    }

    hosts
}

fn summarize_hosts(hosts: &[String]) -> Option<String> {
    if hosts.is_empty() {
        None
    } else if hosts.len() <= 2 {
        Some(hosts.join(" · "))
    } else {
        Some(format!("{} +{}", hosts[..2].join(" · "), hosts.len() - 2))
    }
}

fn extract_search_preview_from_value(value: &Value, depth: usize) -> Option<String> {
    if depth > 4 {
        return None;
    }

    match value {
        Value::String(text) => {
            let trimmed = text.trim();
            if trimmed.is_empty() {
                None
            } else if let Some(summary) = summarize_hosts(&extract_hosts_from_text(trimmed)) {
                Some(summary)
            } else {
                trim_optional_preview(trimmed.to_string(), 120)
            }
        }
        Value::Array(items) => {
            let collected = items
                .iter()
                .filter_map(|item| extract_search_preview_from_value(item, depth + 1))
                .take(2)
                .collect::<Vec<_>>();
            if collected.is_empty() {
                None
            } else {
                Some(collected.join(" · "))
            }
        }
        Value::Object(map) => {
            let preferred_keys = [
                "q",
                "query",
                "queries",
                "url",
                "urls",
                "uri",
                "uris",
                "domain",
                "domains",
                "site",
                "sites",
                "text",
                "prompt",
                "keyword",
                "keywords",
            ];
            for key in preferred_keys {
                if let Some(value) = map.get(key) {
                    if let Some(summary) = extract_search_preview_from_value(value, depth + 1) {
                        return Some(summary);
                    }
                }
            }
            for value in map.values() {
                if let Some(summary) = extract_search_preview_from_value(value, depth + 1) {
                    return Some(summary);
                }
            }
            None
        }
        _ => None,
    }
}

fn build_tool_event_summary(
    item: &Value,
    item_type: &str,
    detail: Option<&str>,
    output: Option<&str>,
) -> Option<String> {
    if matches!(item_type, "webSearch" | "web_search" | "web-search") {
        let preferred_fields = [
            "query",
            "request",
            "input",
            "raw_input",
            "rawInput",
            "arguments",
            "params",
            "parameters",
            "results",
            "sources",
            "items",
            "documents",
            "hits",
            "content",
            "metadata",
        ];
        for key in preferred_fields {
            if let Some(value) = item.get(key) {
                if let Some(summary) = extract_search_preview_from_value(value, 0) {
                    return Some(summary);
                }
            }
        }
        if let Some(detail) = detail {
            if let Some(summary) = summarize_hosts(&extract_hosts_from_text(detail)) {
                return Some(summary);
            }
            if let Some(summary) = trim_optional_preview(detail.to_string(), 120) {
                return Some(summary);
            }
        }
        if let Some(output) = output {
            if let Some(summary) = summarize_hosts(&extract_hosts_from_text(output)) {
                return Some(summary);
            }
        }
    }

    trim_optional_preview(humanize_tool_kind(item_type), 120)
}

fn build_skill_runtime_detail(skill: &AppliedSkillInfo) -> Option<String> {
    let mut lines = vec![
        format!("来源: {}", skill_source_label(&skill.source)),
        format!("路径: {}", skill.path),
    ];
    if let Some(description) = skill
        .description
        .as_ref()
        .and_then(|text| trim_optional_preview(text.clone(), 600))
    {
        lines.push(format!("说明: {description}"));
    }
    trim_optional_preview(lines.join("\n"), 1600)
}

fn emit_applied_skill_events(state: &mut AssistantRuntimeState, skills: &[AppliedSkillInfo]) {
    if skills.is_empty() {
        return;
    }
    break_active_text_event(state);
    for skill in skills {
        upsert_runtime_event(
            state,
            RuntimeChatEvent {
                id: format!("skill-{}", normalize_skill_name(&skill.name)),
                kind: "skill".to_string(),
                title: skill.name.clone(),
                summary: Some(skill_source_label(&skill.source).to_string()),
                status: "completed".to_string(),
                command_id: None,
                file_change_id: None,
                text: None,
                detail: build_skill_runtime_detail(skill),
                output: None,
                tool_call_id: None,
                parent_tool_call_id: None,
                tool_name: None,
                tool_kind: None,
                source: Some(skill.source.clone()),
            },
        );
    }
}

fn build_tool_event_title(item: &Value, fallback_kind: &str) -> String {
    if let Some(title) = item.get("title").and_then(Value::as_str) {
        if !title.trim().is_empty() {
            return title.trim().to_string();
        }
    }
    if let Some(name) = item.get("name").and_then(Value::as_str) {
        if !name.trim().is_empty() {
            return name.trim().to_string();
        }
    }
    let server = item
        .get("server")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty());
    let tool = item
        .get("tool")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty());
    match (server, tool) {
        (Some(server), Some(tool)) => format!("{server} / {tool}"),
        (Some(server), None) => server.to_string(),
        (None, Some(tool)) => tool.to_string(),
        _ => humanize_tool_kind(fallback_kind),
    }
}

fn build_tool_event_detail(item: &Value) -> Option<String> {
    for key in [
        "arguments",
        "input",
        "raw_input",
        "rawInput",
        "params",
        "parameters",
        "request",
        "query",
    ] {
        if let Some(detail) = value_to_display_text(item.get(key), 4000) {
            return Some(detail);
        }
    }
    let item_type = item.get("type").and_then(Value::as_str).unwrap_or_default();
    if matches!(item_type, "webSearch" | "web_search" | "web-search") {
        for key in [
            "results",
            "sources",
            "items",
            "documents",
            "hits",
            "content",
            "metadata",
        ] {
            if let Some(detail) = value_to_display_text(item.get(key), 6000) {
                return Some(detail);
            }
        }
        return value_to_display_text(Some(item), 6000);
    }
    None
}

fn build_tool_event_output(item: &Value) -> Option<String> {
    for key in [
        "result",
        "output",
        "raw_output",
        "rawOutput",
        "aggregated_output",
        "aggregatedOutput",
        "error",
        "text",
        "response",
        "results",
        "sources",
        "items",
        "documents",
        "hits",
    ] {
        if let Some(output) = value_to_display_text(item.get(key), 6000) {
            return Some(output);
        }
    }
    None
}

fn extract_parent_tool_call_id(item: &Value) -> Option<String> {
    for key in [
        "parent_tool_use_id",
        "parent_tool_call_id",
        "parentToolUseId",
        "parentToolCallId",
    ] {
        if let Some(value) = item.get(key).and_then(Value::as_str) {
            let trimmed = value.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }

    item.get("meta")
        .and_then(Value::as_object)
        .and_then(|meta| {
            meta.get("claudeCode")
                .or_else(|| meta.get("claude_code"))
                .and_then(Value::as_object)
        })
        .and_then(|claude_meta| {
            claude_meta
                .get("parentToolUseId")
                .or_else(|| claude_meta.get("parent_tool_use_id"))
                .and_then(Value::as_str)
        })
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(ToString::to_string)
}

fn upsert_runtime_tool_use_event(
    state: &mut AssistantRuntimeState,
    event_id: String,
    title: String,
    summary: Option<String>,
    status: String,
    detail: Option<String>,
    tool_call_id: Option<String>,
    parent_tool_call_id: Option<String>,
    tool_name: Option<String>,
    tool_kind: Option<String>,
    source: Option<String>,
) {
    break_active_text_event(state);
    upsert_runtime_event(
        state,
        RuntimeChatEvent {
            id: event_id,
            kind: "tool_use".to_string(),
            title,
            summary,
            status,
            command_id: None,
            file_change_id: None,
            text: None,
            detail,
            output: None,
            tool_call_id,
            parent_tool_call_id,
            tool_name,
            tool_kind,
            source,
        },
    );
}

fn upsert_runtime_tool_result_event(
    state: &mut AssistantRuntimeState,
    event_id: String,
    title: String,
    summary: Option<String>,
    status: String,
    output: Option<String>,
    tool_call_id: Option<String>,
    parent_tool_call_id: Option<String>,
    tool_name: Option<String>,
    tool_kind: Option<String>,
    source: Option<String>,
) {
    break_active_text_event(state);
    upsert_runtime_event(
        state,
        RuntimeChatEvent {
            id: event_id,
            kind: "tool_result".to_string(),
            title,
            summary,
            status,
            command_id: None,
            file_change_id: None,
            text: None,
            detail: None,
            output,
            tool_call_id,
            parent_tool_call_id,
            tool_name,
            tool_kind,
            source,
        },
    );
}

fn try_upsert_generic_tool_event(
    state: &mut AssistantRuntimeState,
    item: &Value,
    status: &str,
    source: &str,
    ignored_kinds: &[&str],
) -> bool {
    let item_type = item.get("type").and_then(Value::as_str).unwrap_or_default();
    if item_type.is_empty() || ignored_kinds.contains(&item_type) {
        return false;
    }

    let tool_call_id = item
        .get("id")
        .and_then(Value::as_str)
        .map(ToString::to_string)
        .or_else(|| {
            item.get("call_id")
                .and_then(Value::as_str)
                .map(ToString::to_string)
        })
        .unwrap_or_else(|| next_runtime_event_id(state, "tool"));
    let title = build_tool_event_title(item, item_type);
    let detail = build_tool_event_detail(item);
    let output = build_tool_event_output(item);
    let summary = build_tool_event_summary(item, item_type, detail.as_deref(), output.as_deref());
    let parent_tool_call_id = extract_parent_tool_call_id(item);
    let tool_name = item
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(ToString::to_string)
        .or_else(|| Some(title.clone()));

    let tool_call_id_ref = Some(tool_call_id.clone());
    let tool_name_ref = tool_name.clone();
    let tool_kind_ref = Some(item_type.to_string());
    let source_ref = Some(source.to_string());

    upsert_runtime_tool_use_event(
        state,
        format!("tool-use-{tool_call_id}"),
        title.clone(),
        summary.clone(),
        status.to_string(),
        detail,
        tool_call_id_ref.clone(),
        parent_tool_call_id.clone(),
        tool_name_ref.clone(),
        tool_kind_ref.clone(),
        source_ref.clone(),
    );

    if status != "pending" || output.is_some() {
        upsert_runtime_tool_result_event(
            state,
            format!("tool-result-{tool_call_id}"),
            title,
            summary,
            status.to_string(),
            output,
            tool_call_id_ref,
            parent_tool_call_id,
            tool_name_ref,
            tool_kind_ref,
            source_ref,
        );
    }
    true
}

fn status_from_tool_event_item(item: &Value, fallback: &str) -> String {
    match item
        .get("status")
        .and_then(Value::as_str)
        .unwrap_or(fallback)
    {
        "failed" | "declined" | "error" => "error".to_string(),
        "completed" | "success" | "succeeded" => "completed".to_string(),
        "pending" | "in_progress" | "running" => "pending".to_string(),
        _ => fallback.to_string(),
    }
}

fn count_runtime_tool_calls(state: &AssistantRuntimeState) -> usize {
    let mut ids = HashSet::new();
    let mut count = 0usize;

    for event in &state.events {
        if !matches!(event.kind.as_str(), "tool" | "tool_use") {
            continue;
        }
        if let Some(tool_call_id) = event.tool_call_id.as_deref() {
            if ids.insert(tool_call_id.to_string()) {
                count += 1;
            }
            continue;
        }
        count += 1;
    }

    count
}

fn humanize_completion_reason(reason: &str) -> String {
    match reason {
        "end_turn" | "completed" | "success" | "succeeded" => "正常结束".to_string(),
        "cancelled" | "interrupted" => "已中断".to_string(),
        "max_tokens" => "达到最大长度".to_string(),
        "failed" | "error" => "执行失败".to_string(),
        other if other.trim().is_empty() => "任务结束".to_string(),
        other => other.trim().to_string(),
    }
}

fn build_completion_event_summary(
    state: &AssistantRuntimeState,
    stop_reason: &str,
) -> Option<String> {
    let tool_count = count_runtime_tool_calls(state);
    let localized_reason = humanize_completion_reason(stop_reason);
    let has_text_output = !state.content.trim().is_empty() || !state.last_codex_message.trim().is_empty();

    if !has_text_output && tool_count > 0 {
        return Some(format!("无文本输出 · {tool_count} 次工具调用"));
    }
    if tool_count > 0 {
        return Some(format!("{localized_reason} · {tool_count} 次工具调用"));
    }
    Some(localized_reason)
}

fn build_completion_event_detail(
    state: &AssistantRuntimeState,
    agent_type: &str,
    stop_reason: &str,
) -> Option<String> {
    let mut lines = vec![
        format!("Agent: {agent_type}"),
        format!("结束原因: {}", humanize_completion_reason(stop_reason)),
        format!("工具调用: {} 次", count_runtime_tool_calls(state)),
    ];

    let response_text = state.content.trim();
    if response_text.is_empty() {
        lines.push("文本输出: 无".to_string());
    } else {
        lines.push(format!("文本长度: {} 字符", response_text.chars().count()));
    }

    trim_optional_preview(lines.join("\n"), 2000)
}

fn upsert_runtime_completion_event(
    state: &mut AssistantRuntimeState,
    agent_type: &str,
    stop_reason: &str,
    status: &str,
) {
    let event_id = state
        .events
        .iter()
        .find(|event| event.kind == "completion")
        .map(|event| event.id.clone())
        .unwrap_or_else(|| "completion".to_string());

    upsert_runtime_event(
        state,
        RuntimeChatEvent {
            id: event_id,
            kind: "completion".to_string(),
            title: "任务完成".to_string(),
            summary: build_completion_event_summary(state, stop_reason),
            status: status.to_string(),
            command_id: None,
            file_change_id: None,
            text: None,
            detail: build_completion_event_detail(state, agent_type, stop_reason),
            output: None,
            tool_call_id: None,
            parent_tool_call_id: None,
            tool_name: None,
            tool_kind: Some("turn_complete".to_string()),
            source: Some(agent_type.to_string()),
        },
    );
}

fn update_runtime_permission_event(
    state: &mut AssistantRuntimeState,
    request_id: &str,
    status: &str,
    summary: &str,
    output: Option<String>,
) {
    let event_id = format!("permission-{request_id}");
    let existing = state
        .events
        .iter()
        .find(|event| event.id == event_id)
        .cloned();

    let Some(existing) = existing else {
        return;
    };

    upsert_runtime_event(
        state,
        RuntimeChatEvent {
            id: existing.id,
            kind: existing.kind,
            title: existing.title,
            summary: Some(summary.to_string()),
            status: status.to_string(),
            command_id: existing.command_id,
            file_change_id: existing.file_change_id,
            text: existing.text,
            detail: existing.detail,
            output,
            tool_call_id: existing.tool_call_id,
            parent_tool_call_id: existing.parent_tool_call_id,
            tool_name: existing.tool_name,
            tool_kind: existing.tool_kind,
            source: existing.source,
        },
    );
}

fn json_rpc_request_id_key(value: &Value) -> Option<String> {
    match value {
        Value::String(text) => {
            let trimmed = text.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            }
        }
        Value::Number(number) => Some(number.to_string()),
        _ => None,
    }
}

fn build_codex_approval_event_content(
    method: &str,
    params: &Value,
) -> (String, Option<String>, Option<String>) {
    match method {
        "item/commandExecution/requestApproval" => {
            let command = params
                .get("command")
                .and_then(Value::as_str)
                .map(ToString::to_string)
                .or_else(|| value_to_display_text(params.get("commandActions"), 2000));
            let cwd = string_field_from_value(params, &["cwd"]);
            let reason = string_field_from_value(params, &["reason"]);
            let summary = command.clone().or_else(|| reason.clone());
            let detail = trim_optional_preview(
                [
                    command.map(|value| format!("命令: {value}")),
                    cwd.map(|value| format!("目录: {value}")),
                    reason.map(|value| format!("原因: {value}")),
                    value_to_display_text(params.get("availableDecisions"), 2000)
                        .map(|value| format!("可选决策:\n{value}")),
                ]
                .into_iter()
                .flatten()
                .collect::<Vec<_>>()
                .join("\n"),
                5000,
            );
            ("权限请求: 命令执行".to_string(), summary, detail)
        }
        "item/fileChange/requestApproval" | "applyPatchApproval" => {
            let reason = string_field_from_value(params, &["reason"]);
            let grant_root = string_field_from_value(params, &["grantRoot", "grant_root"]);
            let summary = reason.clone().or_else(|| grant_root.clone());
            let detail = trim_optional_preview(
                [
                    reason.map(|value| format!("原因: {value}")),
                    grant_root.map(|value| format!("授权根目录: {value}")),
                    value_to_display_text(params.get("fileChanges"), 3000)
                        .map(|value| format!("文件变更:\n{value}")),
                ]
                .into_iter()
                .flatten()
                .collect::<Vec<_>>()
                .join("\n"),
                5000,
            );
            ("权限请求: 文件修改".to_string(), summary, detail)
        }
        "item/permissions/requestApproval" => {
            let reason = string_field_from_value(params, &["reason"]);
            let summary = reason.clone().or_else(|| Some("请求额外权限".to_string()));
            let detail = trim_optional_preview(
                [
                    reason.map(|value| format!("原因: {value}")),
                    value_to_display_text(params.get("permissions"), 3000)
                        .map(|value| format!("权限内容:\n{value}")),
                ]
                .into_iter()
                .flatten()
                .collect::<Vec<_>>()
                .join("\n"),
                5000,
            );
            ("权限请求: 扩展权限".to_string(), summary, detail)
        }
        "execCommandApproval" => {
            let command = value_to_display_text(params.get("command"), 2000);
            let cwd = string_field_from_value(params, &["cwd"]);
            let reason = string_field_from_value(params, &["reason"]);
            let summary = command.clone().or_else(|| reason.clone());
            let detail = trim_optional_preview(
                [
                    command.map(|value| format!("命令: {value}")),
                    cwd.map(|value| format!("目录: {value}")),
                    reason.map(|value| format!("原因: {value}")),
                ]
                .into_iter()
                .flatten()
                .collect::<Vec<_>>()
                .join("\n"),
                5000,
            );
            ("权限请求: 命令执行".to_string(), summary, detail)
        }
        _ => ("权限请求".to_string(), None, value_to_display_text(Some(params), 5000)),
    }
}

fn build_codex_approval_response_payloads(
    method: &str,
    request_id: &Value,
    params: &Value,
) -> (Option<Value>, Option<Value>) {
    match method {
        "item/commandExecution/requestApproval" => (
            Some(json!({ "id": request_id, "result": { "decision": "accept" } })),
            Some(json!({ "id": request_id, "result": { "decision": "decline" } })),
        ),
        "item/fileChange/requestApproval" => (
            Some(json!({ "id": request_id, "result": { "decision": "accept" } })),
            Some(json!({ "id": request_id, "result": { "decision": "decline" } })),
        ),
        "applyPatchApproval" => (
            Some(json!({ "id": request_id, "result": { "decision": "approved" } })),
            Some(json!({ "id": request_id, "result": { "decision": "denied" } })),
        ),
        "execCommandApproval" => (
            Some(json!({ "id": request_id, "result": { "decision": "approved" } })),
            Some(json!({ "id": request_id, "result": { "decision": "denied" } })),
        ),
        "item/permissions/requestApproval" => (
            Some(json!({
                "id": request_id,
                "result": {
                    "permissions": params.get("permissions").cloned().unwrap_or(Value::Object(serde_json::Map::new())),
                    "scope": "turn"
                }
            })),
            Some(json!({
                "id": request_id,
                "error": {
                    "code": -32000,
                    "message": "Permission denied by user"
                }
            })),
        ),
        _ => (None, None),
    }
}

fn try_handle_codex_app_server_request(
    message: &Value,
    state: &SharedRuntimeState,
) -> CommandResult<bool> {
    let Some(method) = message.get("method").and_then(Value::as_str) else {
        return Ok(false);
    };
    let Some(request_id_value) = message.get("id") else {
        return Ok(false);
    };
    let Some(request_id) = json_rpc_request_id_key(request_id_value) else {
        return Ok(false);
    };

    let supported = [
        "item/commandExecution/requestApproval",
        "item/fileChange/requestApproval",
        "item/permissions/requestApproval",
        "applyPatchApproval",
        "execCommandApproval",
    ];
    if !supported.contains(&method) {
        return Ok(false);
    }

    let params = message.get("params").cloned().unwrap_or(Value::Null);
    let (approve_payload, deny_payload) =
        build_codex_approval_response_payloads(method, request_id_value, &params);
    let (title, summary, detail) = build_codex_approval_event_content(method, &params);

    let mut snapshot = state
        .lock()
        .map_err(|_| BackendCommandError::new("assistant state lock poisoned"))?;
    remember_runtime_permission_request(
        &snapshot.task_id,
        &request_id,
        approve_payload,
        deny_payload,
    );
    upsert_runtime_event(
        &mut snapshot,
        RuntimeChatEvent {
            id: format!("permission-{request_id}"),
            kind: "permission".to_string(),
            title,
            summary,
            status: "pending".to_string(),
            command_id: None,
            file_change_id: None,
            text: None,
            detail,
            output: None,
            tool_call_id: Some(request_id),
            parent_tool_call_id: None,
            tool_name: Some("permission_request".to_string()),
            tool_kind: Some(method.to_string()),
            source: Some("codex-cli".to_string()),
        },
    );
    Ok(true)
}

fn string_field_from_value(value: &Value, keys: &[&str]) -> Option<String> {
    for key in keys {
        if let Some(text) = value
            .get(key)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|text| !text.is_empty())
        {
            return Some(text.to_string());
        }
    }
    None
}

fn nested_tool_call_payload(payload: &Value) -> &Value {
    payload
        .get("tool_call")
        .or_else(|| payload.get("toolCall"))
        .unwrap_or(payload)
}

fn acp_tool_title(payload: &Value) -> String {
    let tool_call = nested_tool_call_payload(payload);
    string_field_from_value(
        tool_call,
        &["title", "tool_name", "toolName", "name", "tool", "kind"],
    )
    .or_else(|| {
        string_field_from_value(payload, &["title", "tool_name", "toolName", "name", "tool"])
    })
    .unwrap_or_else(|| "工具调用".to_string())
}

fn acp_tool_call_id(payload: &Value, state: &mut AssistantRuntimeState) -> String {
    let tool_call = nested_tool_call_payload(payload);
    string_field_from_value(
        tool_call,
        &["tool_call_id", "toolCallId", "id", "call_id", "callId"],
    )
    .or_else(|| {
        string_field_from_value(
            payload,
            &["tool_call_id", "toolCallId", "id", "call_id", "callId"],
        )
    })
    .unwrap_or_else(|| next_runtime_event_id(state, "tool"))
}

fn acp_tool_input(payload: &Value) -> Option<String> {
    let tool_call = nested_tool_call_payload(payload);
    for source in [payload, tool_call] {
        if let Some(detail) = value_to_display_text(source.get("raw_input"), 4000)
            .or_else(|| value_to_display_text(source.get("rawInput"), 4000))
            .or_else(|| value_to_display_text(source.get("input"), 4000))
            .or_else(|| value_to_display_text(source.get("arguments"), 4000))
            .or_else(|| value_to_display_text(source.get("params"), 4000))
            .or_else(|| value_to_display_text(source.get("parameters"), 4000))
        {
            return Some(detail);
        }
    }
    None
}

fn acp_tool_output(payload: &Value) -> Option<String> {
    let tool_call = nested_tool_call_payload(payload);
    for source in [payload, tool_call] {
        if let Some(output) = value_to_display_text(source.get("result"), 6000)
            .or_else(|| value_to_display_text(source.get("output"), 6000))
            .or_else(|| value_to_display_text(source.get("raw_output"), 6000))
            .or_else(|| value_to_display_text(source.get("rawOutput"), 6000))
            .or_else(|| value_to_display_text(source.get("error"), 6000))
            .or_else(|| value_to_display_text(source.get("content"), 6000))
        {
            return Some(output);
        }
    }
    None
}

fn acp_parent_tool_call_id(payload: &Value) -> Option<String> {
    extract_parent_tool_call_id(payload)
        .or_else(|| extract_parent_tool_call_id(nested_tool_call_payload(payload)))
}

fn acp_tool_name(payload: &Value, fallback_title: &str) -> String {
    let tool_call = nested_tool_call_payload(payload);
    string_field_from_value(tool_call, &["tool_name", "toolName", "name", "tool"])
        .or_else(|| string_field_from_value(payload, &["tool_name", "toolName", "name", "tool"]))
        .unwrap_or_else(|| fallback_title.to_string())
}

fn acp_permission_detail(
    payload: &Value,
    tool_title: &str,
    tool_input: Option<&str>,
) -> Option<String> {
    let mut lines = Vec::new();
    if let Some(request_id) = string_field_from_value(payload, &["request_id", "requestId", "id"]) {
        lines.push(format!("请求 ID: {request_id}"));
    }
    lines.push(format!("工具: {tool_title}"));
    if let Some(input) = tool_input {
        lines.push(format!("参数:\n{input}"));
    }
    if let Some(options) = value_to_display_text(payload.get("options"), 2000) {
        lines.push(format!("选项:\n{options}"));
    }
    trim_optional_preview(lines.join("\n"), 5000)
}

fn handle_acp_style_runtime_event(
    state: &mut AssistantRuntimeState,
    event_type: &str,
    payload: &Value,
    source: &str,
) -> bool {
    match event_type {
        "content_delta" | "contentDelta" => {
            if let Some(text) = string_field_from_value(payload, &["delta", "text", "content"]) {
                state.content.push_str(&text);
                append_text_event(state, &text, false);
                return true;
            }
            false
        }
        "tool_call" | "toolCall" => {
            let title = acp_tool_title(payload);
            let tool_call_id = acp_tool_call_id(payload, state);
            let detail = acp_tool_input(payload);
            let summary = build_tool_event_summary(
                nested_tool_call_payload(payload),
                &title,
                detail.as_deref(),
                None,
            );
            upsert_runtime_tool_use_event(
                state,
                format!("tool-use-{tool_call_id}"),
                title.clone(),
                summary,
                "pending".to_string(),
                detail,
                Some(tool_call_id),
                acp_parent_tool_call_id(payload),
                Some(acp_tool_name(payload, &title)),
                Some("tool_call".to_string()),
                Some(source.to_string()),
            );
            true
        }
        "tool_call_update" | "toolCallUpdate" => {
            let title = acp_tool_title(payload);
            let status = status_from_tool_event_item(payload, "completed");
            let tool_call_id = acp_tool_call_id(payload, state);
            let detail = acp_tool_input(payload);
            let output = acp_tool_output(payload);
            let summary = build_tool_event_summary(
                nested_tool_call_payload(payload),
                &title,
                detail.as_deref(),
                output.as_deref(),
            );
            let parent_tool_call_id = acp_parent_tool_call_id(payload);
            let tool_name = Some(acp_tool_name(payload, &title));
            let tool_call_id_ref = Some(tool_call_id.clone());
            upsert_runtime_tool_use_event(
                state,
                format!("tool-use-{tool_call_id}"),
                title.clone(),
                summary.clone(),
                status.clone(),
                detail,
                tool_call_id_ref.clone(),
                parent_tool_call_id.clone(),
                tool_name.clone(),
                Some("tool_call".to_string()),
                Some(source.to_string()),
            );
            if status != "pending" || output.is_some() {
                upsert_runtime_tool_result_event(
                    state,
                    format!("tool-result-{tool_call_id}"),
                    title,
                    summary,
                    status,
                    output,
                    tool_call_id_ref,
                    parent_tool_call_id,
                    tool_name,
                    Some("tool_call_update".to_string()),
                    Some(source.to_string()),
                );
            }
            true
        }
        "permission_request" | "permissionRequest" => {
            let title = acp_tool_title(payload);
            let request_id = string_field_from_value(payload, &["request_id", "requestId", "id"])
                .unwrap_or_else(|| next_runtime_event_id(state, "permission"));
            let tool_input = acp_tool_input(payload);
            remember_runtime_permission_request(&state.task_id, &request_id, None, None);
            upsert_runtime_event(
                state,
                RuntimeChatEvent {
                    id: format!("permission-{request_id}"),
                    kind: "permission".to_string(),
                    title: format!("权限请求: {title}"),
                    summary: Some("等待批准或拒绝".to_string()),
                    status: "pending".to_string(),
                    command_id: None,
                    file_change_id: None,
                    text: None,
                    detail: acp_permission_detail(payload, &title, tool_input.as_deref()),
                    output: None,
                    tool_call_id: Some(request_id),
                    parent_tool_call_id: acp_parent_tool_call_id(payload),
                    tool_name: Some(acp_tool_name(payload, &title)),
                    tool_kind: Some("permission_request".to_string()),
                    source: Some(source.to_string()),
                },
            );
            true
        }
        "turn_complete" | "turnComplete" => {
            let stop_reason =
                string_field_from_value(payload, &["stop_reason", "stopReason", "reason"])
                    .unwrap_or_else(|| "completed".to_string());
            let agent_type =
                string_field_from_value(payload, &["agent_type", "agentType", "agent"])
                    .unwrap_or_else(|| source.to_string());
            upsert_runtime_completion_event(state, &agent_type, &stop_reason, "completed");
            true
        }
        "status_changed" | "statusChanged" => {
            let status_text = string_field_from_value(payload, &["status"])
                .unwrap_or_else(|| "unknown".to_string());
            let status = if matches!(status_text.as_str(), "error" | "disconnected" | "failed") {
                "error"
            } else if matches!(status_text.as_str(), "running" | "pending" | "connecting") {
                "pending"
            } else {
                "completed"
            };
            let event_id = next_runtime_event_id(state, "status");
            upsert_runtime_event(
                state,
                RuntimeChatEvent {
                    id: event_id,
                    kind: "status".to_string(),
                    title: "状态变更".to_string(),
                    summary: Some(status_text.clone()),
                    status: status.to_string(),
                    command_id: None,
                    file_change_id: None,
                    text: None,
                    detail: value_to_display_text(Some(payload), 3000),
                    output: None,
                    tool_call_id: None,
                    parent_tool_call_id: None,
                    tool_name: None,
                    tool_kind: Some("status_changed".to_string()),
                    source: Some(source.to_string()),
                },
            );
            true
        }
        "error" => {
            let message = string_field_from_value(payload, &["message", "error", "text"])
                .unwrap_or_else(|| "Agent 返回错误".to_string());
            let event_id = next_runtime_event_id(state, "error");
            upsert_runtime_event(
                state,
                RuntimeChatEvent {
                    id: event_id,
                    kind: "error".to_string(),
                    title: "Agent 错误".to_string(),
                    summary: Some(message.clone()),
                    status: "error".to_string(),
                    command_id: None,
                    file_change_id: None,
                    text: None,
                    detail: value_to_display_text(Some(payload), 5000),
                    output: None,
                    tool_call_id: None,
                    parent_tool_call_id: None,
                    tool_name: None,
                    tool_kind: Some("error".to_string()),
                    source: Some(source.to_string()),
                },
            );
            if state.content.trim().is_empty() {
                state.content = format!("错误: {message}");
            }
            true
        }
        _ => false,
    }
}

fn extract_acp_style_event(value: &Value) -> Option<(String, Value)> {
    if let Some(event) = value.get("event").and_then(Value::as_object) {
        if let Some(event_type) = event
            .get("type")
            .or_else(|| event.get("kind"))
            .or_else(|| event.get("name"))
            .and_then(Value::as_str)
        {
            let payload = event
                .get("payload")
                .cloned()
                .unwrap_or_else(|| Value::Object(event.clone()));
            return Some((event_type.to_string(), payload));
        }
    }

    if let Some(event_type) = value
        .get("type")
        .or_else(|| value.get("kind"))
        .and_then(Value::as_str)
    {
        let known = [
            "content_delta",
            "contentDelta",
            "tool_call",
            "toolCall",
            "tool_call_update",
            "toolCallUpdate",
            "permission_request",
            "permissionRequest",
            "turn_complete",
            "turnComplete",
            "status_changed",
            "statusChanged",
            "error",
        ];
        if known.contains(&event_type) {
            let payload = value
                .get("payload")
                .cloned()
                .unwrap_or_else(|| value.clone());
            return Some((event_type.to_string(), payload));
        }
    }

    None
}

fn push_progress_event(state: &mut AssistantRuntimeState, text: &str) {
    if !push_progress(state, text) {
        return;
    }

    break_active_text_event(state);
    let id = next_runtime_event_id(state, "progress");
    state.events.push(RuntimeChatEvent {
        id,
        kind: "progress".to_string(),
        title: text.trim().to_string(),
        summary: None,
        status: "completed".to_string(),
        command_id: None,
        file_change_id: None,
        text: None,
        detail: None,
        output: None,
        tool_call_id: None,
        parent_tool_call_id: None,
        tool_name: None,
        tool_kind: None,
        source: None,
    });
    emit_runtime_stream_event(
        state,
        RuntimeStreamEventData::Progress {
            text: text.trim().to_string(),
        },
    );
    if let Some(event) = state.events.last().cloned() {
        emit_runtime_stream_event(state, RuntimeStreamEventData::Timeline { event });
    }
}

fn sync_thinking_event(state: &mut AssistantRuntimeState) {
    let thinking = state.thinking.trim().to_string();
    if thinking.is_empty() {
        return;
    }

    upsert_runtime_event(
        state,
        RuntimeChatEvent {
            id: "thinking".to_string(),
            kind: "thinking".to_string(),
            title: "思考过程".to_string(),
            summary: Some("模型正在分析任务".to_string()),
            status: "completed".to_string(),
            command_id: None,
            file_change_id: None,
            text: Some(thinking),
            detail: None,
            output: None,
            tool_call_id: None,
            parent_tool_call_id: None,
            tool_name: None,
            tool_kind: None,
            source: None,
        },
    );
}

fn append_text_event(state: &mut AssistantRuntimeState, text: &str, force_new_segment: bool) {
    if text.is_empty() {
        return;
    }

    emit_runtime_stream_event(
        state,
        RuntimeStreamEventData::Delta {
            text: text.to_string(),
        },
    );

    if force_new_segment {
        break_active_text_event(state);
    }

    if let Some(active_id) = state.active_text_event_id.clone() {
        let mut updated_event: Option<RuntimeChatEvent> = None;
        if let Some(existing) = state
            .events
            .iter_mut()
            .find(|entry| entry.id == active_id && entry.kind == "text")
        {
            existing.title.push_str(text);
            updated_event = Some(existing.clone());
        }
        if let Some(event) = updated_event {
            emit_runtime_stream_event(state, RuntimeStreamEventData::Timeline { event });
            return;
        }
    }

    let id = next_runtime_event_id(state, "text");
    state.events.push(RuntimeChatEvent {
        id: id.clone(),
        kind: "text".to_string(),
        title: text.to_string(),
        summary: None,
        status: "completed".to_string(),
        command_id: None,
        file_change_id: None,
        text: None,
        detail: None,
        output: None,
        tool_call_id: None,
        parent_tool_call_id: None,
        tool_name: None,
        tool_kind: None,
        source: None,
    });
    state.active_text_event_id = Some(id);
    if let Some(event) = state.events.last().cloned() {
        emit_runtime_stream_event(state, RuntimeStreamEventData::Timeline { event });
    }
}

fn estimate_runtime_stats(state: &AssistantRuntimeState) -> Option<RuntimeStats> {
    let duration_ms = state.started_at.elapsed().as_millis() as u64;
    if duration_ms == 0 {
        return None;
    }

    let sample = [
        state.content.as_str(),
        state.thinking.as_str(),
        &state.progress.join("\n"),
    ]
    .join("\n");
    let estimated_tokens = ((sample.trim().chars().count() as f64) / 2.6).round() as u64;
    let tokens_per_second = if duration_ms == 0 {
        0.0
    } else {
        ((estimated_tokens as f64) / (duration_ms as f64 / 1000.0) * 10.0).round() / 10.0
    };

    Some(RuntimeStats {
        duration_ms,
        estimated_tokens,
        tokens_per_second,
    })
}

fn extract_codex_file_change_entries(item: &Value) -> Vec<(String, String, String)> {
    let base_id = item
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or("file-change");
    let changes = item
        .get("changes")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();

    if changes.is_empty() {
        return vec![(
            base_id.to_string(),
            "文件".to_string(),
            "修改文件".to_string(),
        )];
    }

    changes
        .into_iter()
        .enumerate()
        .map(|(index, entry)| {
            let suffix = if index == 0 {
                base_id.to_string()
            } else {
                format!("{base_id}:{index}")
            };
            let file_path = entry
                .get("path")
                .and_then(Value::as_str)
                .unwrap_or("文件")
                .to_string();
            let summary = entry
                .get("kind")
                .and_then(Value::as_str)
                .unwrap_or("修改文件")
                .to_string();
            (suffix, file_path, summary)
        })
        .collect()
}

fn build_message_meta(
    state: &AssistantRuntimeState,
    attachments: Option<Vec<Value>>,
    interrupted: bool,
) -> Option<String> {
    let mut meta = serde_json::Map::new();
    if !state.thinking.trim().is_empty() {
        meta.insert(
            "thinking".to_string(),
            Value::String(state.thinking.clone()),
        );
    }
    if !state.progress.is_empty() {
        meta.insert(
            "progress".to_string(),
            Value::Array(state.progress.iter().cloned().map(Value::String).collect()),
        );
    }
    if !state.commands.is_empty() {
        meta.insert(
            "commands".to_string(),
            serde_json::to_value(&state.commands).unwrap_or(Value::Array(Vec::new())),
        );
    }
    if !state.file_changes.is_empty() {
        meta.insert(
            "fileChanges".to_string(),
            serde_json::to_value(&state.file_changes).unwrap_or(Value::Array(Vec::new())),
        );
    }
    if !state.events.is_empty() {
        meta.insert(
            "events".to_string(),
            serde_json::to_value(&state.events).unwrap_or(Value::Array(Vec::new())),
        );
    }
    if let Some(stats) = estimate_runtime_stats(state) {
        meta.insert(
            "stats".to_string(),
            serde_json::to_value(stats).unwrap_or(Value::Null),
        );
    }
    if let Some(attachments) = attachments.filter(|items| !items.is_empty()) {
        meta.insert("attachments".to_string(), Value::Array(attachments));
    }
    if interrupted {
        meta.insert("interrupted".to_string(), Value::Bool(true));
    }
    if meta.is_empty() {
        None
    } else {
        Some(Value::Object(meta).to_string())
    }
}

fn assistant_preview_content(state: &AssistantRuntimeState) -> String {
    if !state.content.trim().is_empty() {
        return trim_preview(&state.content, 8000);
    }
    if !state.last_codex_message.trim().is_empty() {
        return trim_preview(&state.last_codex_message, 8000);
    }
    if !state.progress.is_empty() {
        return trim_preview(&state.progress.join("\n"), 8000);
    }
    "正在执行任务...".to_string()
}

fn interrupted_preview_content(state: &AssistantRuntimeState) -> String {
    let preview = assistant_preview_content(state);
    if preview == "正在执行任务..." {
        "任务已中断。".to_string()
    } else {
        preview
    }
}

fn persist_assistant_preview(
    task_id: &str,
    assistant_message_id: &str,
    state: &SharedRuntimeState,
) -> CommandResult<()> {
    let snapshot = {
        let state = state
            .lock()
            .map_err(|_| BackendCommandError::new("assistant state lock poisoned"))?;
        (
            assistant_preview_content(&state),
            build_message_meta(&state, None, false),
            format!(
                "{}{}",
                state.raw_stdout,
                if state.raw_stderr.is_empty() {
                    String::new()
                } else {
                    format!("\n{}", state.raw_stderr)
                }
            ),
        )
    };

    let conn = open_db()?;
    conn.execute(
        "UPDATE messages SET content = ?, meta = ? WHERE id = ?",
        params![snapshot.0, snapshot.1, assistant_message_id],
    )?;
    conn.execute(
        "UPDATE tasks SET output = ? WHERE id = ?",
        params![snapshot.2, task_id],
    )?;
    Ok(())
}

fn update_task_running_state(conn: &Connection, task_id: &str, now: &str) -> CommandResult<()> {
    conn.execute(
        "UPDATE tasks SET status = 'running', started_at = COALESCE(started_at, ?), completed_at = NULL WHERE id = ?",
        params![now, task_id],
    )?;
    Ok(())
}

fn get_latest_interrupted_assistant_message(
    conn: &Connection,
    task_id: &str,
) -> CommandResult<String> {
    let mut stmt = conn.prepare(
        "
        SELECT content, meta
        FROM messages
        WHERE task_id = ? AND role = 'assistant'
        ORDER BY created_at DESC, id DESC
        LIMIT 8
        ",
    )?;
    let rows = stmt.query_map([task_id], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?))
    })?;
    for row in rows {
        let (content, meta) = row?;
        let Some(meta) = meta else {
            continue;
        };
        let Ok(value) = serde_json::from_str::<Value>(&meta) else {
            continue;
        };
        if value
            .get("interrupted")
            .and_then(Value::as_bool)
            .unwrap_or(false)
            && !content.trim().is_empty()
        {
            return Ok(content.trim().to_string());
        }
    }
    Ok(String::new())
}

fn build_interrupted_continuation_message(interrupted_content: &str, message: &str) -> String {
    [
        "上一次回复被用户手动结束，请将下面内容视为同一轮对话的中断上下文，继续往下完成，不要把它当成新的独立提问重新回答。",
        "",
        "【上次中断内容】",
        interrupted_content,
        "",
        "【本次用户新消息】",
        message,
    ]
    .join("\n")
}

fn build_automatic_commit_message(
    conn: &Connection,
    task_id: &str,
    directory: &str,
    staged_files: &[GitFile],
) -> CommandResult<String> {
    let settings = read_git_settings(conn)?;
    let task = conn
        .prepare("SELECT title, prompt, target_branch, worktree_branch FROM tasks WHERE id = ?")?
        .query_row([task_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, Option<String>>(2)?,
                row.get::<_, Option<String>>(3)?,
            ))
        })
        .optional()?
        .ok_or_else(|| BackendCommandError::new("任务不存在"))?;

    let summary = build_git_change_summary_for_directory(directory, &task.0, &task.1, staged_files);
    let short_stat = build_change_short_stat(staged_files).if_empty_then(
        run_git_allow_failure(directory, &["diff", "--cached", "--shortstat"])
            .trim(),
    );
    let commit_type = infer_commit_type(
        &format!("{} {}", task.0, task.1),
        &format!(
            "{} {}",
            summary,
            staged_files
                .iter()
                .map(|file| file.path.as_str())
                .collect::<Vec<_>>()
                .join(" ")
        ),
    );
    let default_commit = build_default_commit_message(directory, &task.0, &task.1, staged_files);

    let template_context = HashMap::from([
        ("taskTitle", task.0.clone()),
        ("taskPrompt", strip_markdown(&task.1)),
        ("summary", summary.clone()),
        (
            "shortStat",
            short_stat.if_empty_then(&format!("{} files changed", staged_files.len())),
        ),
        (
            "currentBranch",
            run_git_allow_failure(directory, &["rev-parse", "--abbrev-ref", "HEAD"])
                .trim()
                .to_string()
                .if_empty_then(task.3.as_deref().unwrap_or("")),
        ),
        (
            "targetBranch",
            task.2.unwrap_or_else(|| get_base_branch(directory)),
        ),
        (
            "changedFiles",
            staged_files
                .iter()
                .map(|file| file.path.as_str())
                .collect::<Vec<_>>()
                .join(", "),
        ),
        (
            "changedFilesList",
            staged_files
                .iter()
                .take(8)
                .map(|file| format!("- {}", file.path))
                .collect::<Vec<_>>()
                .join("\n"),
        ),
        ("changedFileCount", staged_files.len().to_string()),
        ("commitType", commit_type.to_string()),
        ("defaultCommit", default_commit.clone()),
    ]);

    if settings.auto_generate_commit_message {
        let fallback = default_commit.clone();
        let rendered = if settings.use_custom_commit_prompt {
            let source = settings.custom_commit_prompt.trim();
            if source.is_empty() {
                fallback
            } else if source.contains('{') {
                let mut rendered = source.to_string();
                for (key, value) in &template_context {
                    rendered = rendered.replace(&format!("{{{key}}}"), value);
                }
                rendered.trim().to_string().if_empty_then(&default_commit)
            } else {
                format!("{source} {default_commit}").trim().to_string()
            }
        } else {
            fallback
        };
        return Ok(truncate_single_line(&rendered, 72).if_empty_then(&default_commit));
    }

    Ok(default_commit)
}

fn auto_stage_and_commit_task_changes(
    conn: &Connection,
    task_id: &str,
    directory: &str,
) -> CommandResult<()> {
    if run_git(directory, &["rev-parse", "--is-inside-work-tree"]).is_err() {
        return Ok(());
    }

    let status_before = run_git_allow_failure(directory, &["status", "--porcelain"]);
    if status_before.trim().is_empty() {
        return Ok(());
    }

    let settings = read_git_settings(conn)?;
    let _ = sync_git_ignore_settings_for_directory(directory, &settings)?;
    run_git(directory, &["add", "--all"])?;
    let staged_files = apply_numstat(
        parse_diff_name_status(&run_git_allow_failure(
            directory,
            &["diff", "--cached", "--name-status"],
        )),
        &parse_diff_numstat(&run_git_allow_failure(
            directory,
            &["diff", "--cached", "--numstat"],
        )),
    );
    if staged_files.is_empty() {
        return Ok(());
    }

    let message = build_automatic_commit_message(conn, task_id, directory, &staged_files)?;
    let settings = read_git_settings(conn)?;
    ensure_git_identity(directory)?;
    if settings.bypass_git_hooks {
        run_git(directory, &["commit", "--no-verify", "-m", &message])?;
    } else {
        run_git(directory, &["commit", "-m", &message])?;
    }
    Ok(())
}

fn open_output_path(target: &str, reveal: bool, _directory: Option<&str>) -> CommandResult<()> {
    #[cfg(target_os = "macos")]
    {
        if reveal {
            run_command("open", &["-R", target], None)?;
        } else {
            run_command("open", &[target], None)?;
        }
        return Ok(());
    }

    #[cfg(target_os = "windows")]
    {
        if reveal {
            run_command("explorer.exe", &["/select,", target], None)?;
        } else {
            run_command("explorer.exe", &[target], None)?;
        }
        return Ok(());
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let open_target = if reveal {
            _directory.unwrap_or(target)
        } else {
            target
        };
        run_command("xdg-open", &[open_target], None)?;
        Ok(())
    }
}

fn editor_app_name(editor: &str) -> Option<&'static str> {
    match editor {
        "vscode" => Some("Visual Studio Code"),
        "vscodium" => Some("VSCodium"),
        "cursor" => Some("Cursor"),
        "windsurf" => Some("Windsurf"),
        "code-server" => Some("Code Server"),
        "antigravity" => Some("Antigravity"),
        "webstorm" => Some("WebStorm"),
        "pycharm" => Some("PyCharm"),
        "intellij" => Some("IntelliJ IDEA"),
        "zed" => Some("Zed"),
        "xcode" => Some("Xcode"),
        "sublime-text" => Some("Sublime Text"),
        _ => None,
    }
}

fn normalize_limit(value: Option<i64>) -> i64 {
    let parsed = value.unwrap_or(DEFAULT_PAGE_SIZE);
    if parsed <= 0 {
        return DEFAULT_PAGE_SIZE;
    }
    parsed.min(MAX_PAGE_SIZE)
}

fn normalize_relative(root: &Path, absolute: &Path) -> String {
    absolute
        .strip_prefix(root)
        .unwrap_or(absolute)
        .to_string_lossy()
        .replace('\\', "/")
}

fn resolve_within_root(root: &str, target_path: Option<&str>) -> CommandResult<(PathBuf, PathBuf)> {
    let resolved_root = fs::canonicalize(root).unwrap_or_else(|_| PathBuf::from(root));
    let resolved_target = if let Some(target_path) = target_path {
        resolved_root.join(target_path)
    } else {
        resolved_root.clone()
    };
    let normalized = resolved_target
        .canonicalize()
        .unwrap_or_else(|_| resolved_target.clone());

    if normalized != resolved_root && !normalized.starts_with(&resolved_root) {
        return Err(BackendCommandError::new("path escapes project root"));
    }

    Ok((resolved_root, resolved_target))
}

fn ignored_name(name: &str) -> bool {
    matches!(name, ".DS_Store")
}

fn ignored_directory_name(name: &str) -> bool {
    matches!(
        name,
        ".git"
            | ".next"
            | ".vscode"
            | "node_modules"
            | "dist"
            | "build"
            | "out"
            | "coverage"
            | "target"
    )
}

fn trim_terminal_output(value: &str) -> String {
    if value.len() <= TERMINAL_OUTPUT_LIMIT {
        value.to_string()
    } else {
        format!(
            "{}\n\x1b[90m[output truncated]\x1b[0m",
            &value[..TERMINAL_OUTPUT_LIMIT]
        )
    }
}

fn expand_home_path(input: &str) -> String {
    let home = home_dir()
        .map(|path| path.to_string_lossy().to_string())
        .unwrap_or_else(|| "~".to_string());
    if input == "~" {
        return home;
    }
    if let Some(rest) = input.strip_prefix("~/") {
        return Path::new(&home).join(rest).to_string_lossy().to_string();
    }
    input.to_string()
}

fn resolve_terminal_directory(input: &str) -> CommandResult<String> {
    let target = input.trim().to_string().if_empty_then("~");
    let expanded = expand_home_path(&target);
    let resolved = if Path::new(&expanded).is_absolute() {
        PathBuf::from(expanded)
    } else {
        std::env::current_dir()?.join(expanded)
    };
    let stat = fs::metadata(&resolved)?;
    if !stat.is_dir() {
        return Err(BackendCommandError::new("目标不是文件夹"));
    }
    Ok(resolved.to_string_lossy().to_string())
}

fn resolve_cd_target(raw_target: Option<&str>, cwd: &str) -> CommandResult<String> {
    let target = raw_target
        .unwrap_or("")
        .trim()
        .to_string()
        .if_empty_then("~");
    let expanded = expand_home_path(&target);
    let next_cwd = if Path::new(&expanded).is_absolute() {
        PathBuf::from(expanded)
    } else {
        Path::new(cwd).join(expanded)
    };
    let stat = fs::metadata(&next_cwd)?;
    if !stat.is_dir() {
        return Err(BackendCommandError::new("目标不是文件夹"));
    }
    Ok(next_cwd.to_string_lossy().to_string())
}

fn normalize_terminal_command(command: &str) -> String {
    let trimmed = command.trim();
    if trimmed.starts_with("ls ") || trimmed == "ls" {
        if !trimmed.contains(" -G") && !trimmed.contains(" --color") {
            let suffix = trimmed.strip_prefix("ls").unwrap_or("").trim();
            #[cfg(target_os = "macos")]
            {
                return format!("CLICOLOR_FORCE=1 LSCOLORS=ExFxCxDxBxegedabagacad ls -G {suffix}")
                    .trim()
                    .to_string();
            }
            #[cfg(not(target_os = "macos"))]
            {
                return format!("ls --color=always {suffix}").trim().to_string();
            }
        }
    }

    if let Some(rest) = trimmed.strip_prefix("git ") {
        return format!("git -c color.ui=always {rest}");
    }

    trimmed.to_string()
}

#[cfg(unix)]
fn is_executable(metadata: &fs::Metadata) -> bool {
    use std::os::unix::fs::PermissionsExt;
    metadata.permissions().mode() & 0o111 != 0
}

#[cfg(not(unix))]
fn is_executable(_metadata: &fs::Metadata) -> bool {
    true
}

fn longest_common_prefix(values: &[String]) -> String {
    if values.is_empty() {
        return String::new();
    }
    let mut prefix = values[0].clone();
    for value in values.iter().skip(1) {
        while !value.starts_with(&prefix) && !prefix.is_empty() {
            prefix.pop();
        }
        if prefix.is_empty() {
            break;
        }
    }
    prefix
}

fn terminal_completion_context(line: &str) -> (String, String, bool) {
    let trailing_space = line
        .chars()
        .last()
        .map(|char| char.is_whitespace())
        .unwrap_or(false);
    let token = if trailing_space {
        String::new()
    } else {
        line.split_whitespace().last().unwrap_or("").to_string()
    };
    let token_start = line.len().saturating_sub(token.len());
    let before_token = line[..token_start].to_string();
    let is_command_position = before_token.trim().is_empty();
    (token, before_token, is_command_position)
}

fn list_executable_commands(prefix: &str) -> Vec<String> {
    let mut folders = HashSet::new();
    let mut command_names = HashSet::new();

    for folder in merged_path_entries() {
        if !folders.insert(folder.clone()) {
            continue;
        }
        let Ok(entries) = fs::read_dir(&folder) else {
            continue;
        };
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if !name.starts_with(prefix) {
                continue;
            }
            let Ok(metadata) = entry.metadata() else {
                continue;
            };
            if !metadata.is_file() || !is_executable(&metadata) {
                continue;
            }
            command_names.insert(name);
        }
    }

    let mut items = command_names.into_iter().collect::<Vec<_>>();
    items.sort();
    items
}

fn list_path_completions(cwd: &str, token: &str) -> CommandResult<Vec<(String, String)>> {
    let expanded_token = expand_home_path(token);
    let separator_index = expanded_token.rfind('/');
    let (base_dir_raw, fragment) = match separator_index {
        Some(index) => (&expanded_token[..=index], &expanded_token[index + 1..]),
        None => ("", expanded_token.as_str()),
    };
    let base_dir = if base_dir_raw.is_empty() {
        PathBuf::from(cwd)
    } else if Path::new(base_dir_raw).is_absolute() {
        PathBuf::from(base_dir_raw)
    } else {
        Path::new(cwd).join(base_dir_raw)
    };

    let entries = fs::read_dir(&base_dir)?;
    let mut matches = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if !name.starts_with(fragment) {
            continue;
        }
        let is_dir = entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false);
        let suffix = if is_dir { "/" } else { "" };
        let display = format!("{name}{suffix}");
        matches.push((display.clone(), format!("{base_dir_raw}{display}")));
    }
    matches.sort_by(|left, right| left.0.cmp(&right.0));
    Ok(matches)
}

fn mime_type(extension: &str) -> &'static str {
    match extension {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "svg" => "image/svg+xml",
        "ico" => "image/x-icon",
        "avif" => "image/avif",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "mov" => "video/quicktime",
        "m4v" => "video/x-m4v",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "ogg" => "audio/ogg",
        "m4a" => "audio/mp4",
        "aac" => "audio/aac",
        "flac" => "audio/flac",
        "pdf" => "application/pdf",
        _ => "application/octet-stream",
    }
}

fn preview_kind(extension: &str, binary: bool) -> &'static str {
    match extension {
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "bmp" | "svg" | "ico" | "avif" => "image",
        "mp4" | "webm" | "mov" | "m4v" => "video",
        "mp3" | "wav" | "ogg" | "m4a" | "aac" | "flac" => "audio",
        "pdf" => "pdf",
        _ if binary => "binary",
        _ => "text",
    }
}

fn is_probably_binary(bytes: &[u8]) -> bool {
    bytes.iter().take(8000).any(|byte| *byte == 0)
}

fn create_search_score(query: &str, relative_path: &str, name: &str) -> i32 {
    if query.is_empty() {
        return 1;
    }
    let normalized_name = name.to_lowercase();
    let normalized_path = relative_path.to_lowercase();
    if normalized_name == query {
        100
    } else if normalized_name.starts_with(query) {
        80
    } else if normalized_name.contains(query) {
        60
    } else if normalized_path.starts_with(query) {
        40
    } else if normalized_path.contains(query) {
        20
    } else {
        0
    }
}

fn create_skill_search_score(query: &str, name: &str, path: &str, source: &str) -> i32 {
    if query.is_empty() {
        return 1;
    }
    let normalized_name = name.to_lowercase();
    let normalized_path = path.to_lowercase();
    let normalized_source = source.to_lowercase();
    if normalized_name == query {
        100
    } else if normalized_name.starts_with(query) {
        80
    } else if normalized_name.contains(query) {
        60
    } else if normalized_path.contains(query) {
        30
    } else if normalized_source.contains(query) {
        10
    } else {
        0
    }
}

fn normalize_skill_name(value: &str) -> String {
    value.trim().to_ascii_lowercase()
}

fn normalize_optional_home_path(value: &str) -> Option<PathBuf> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed == "~" {
        return home_dir();
    }
    if let Some(rest) = trimmed.strip_prefix("~/") {
        return home_dir().map(|home| home.join(rest));
    }
    if trimmed == "$HOME" || trimmed == "${HOME}" {
        return home_dir();
    }
    if let Some(rest) = trimmed.strip_prefix("$HOME/") {
        return home_dir().map(|home| home.join(rest));
    }
    if let Some(rest) = trimmed.strip_prefix("${HOME}/") {
        return home_dir().map(|home| home.join(rest));
    }
    Some(PathBuf::from(trimmed))
}

fn resolve_optional_agent_home(env_name: &str, default_dir_name: &str) -> Option<PathBuf> {
    if let Ok(value) = std::env::var(env_name) {
        if let Some(path) = normalize_optional_home_path(&value) {
            return Some(path);
        }
    }
    home_dir().map(|home| home.join(default_dir_name))
}

fn extract_skill_description(path: &Path) -> Option<String> {
    let file = fs::File::open(path).ok()?;
    let reader = BufReader::new(file);
    let mut lines = reader.lines();
    let first_line = lines.next()?.ok()?;
    if first_line.trim() != "---" {
        return None;
    }

    let mut description = None;
    let mut lines_read = 1usize;
    for line_result in lines {
        if lines_read >= MAX_SKILL_FRONTMATTER_LINES {
            break;
        }
        lines_read += 1;
        let line = match line_result {
            Ok(value) => value,
            Err(_) => break,
        };
        let trimmed = line.trim();
        if trimmed == "---" {
            return description;
        }
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if let Some((key, value)) = trimmed.split_once(':') {
            if key.trim().eq_ignore_ascii_case("description") {
                let mut normalized = value.trim().to_string();
                if normalized.len() >= 2 {
                    let bytes = normalized.as_bytes();
                    let first = bytes[0];
                    let last = bytes[bytes.len() - 1];
                    if (first == b'"' && last == b'"') || (first == b'\'' && last == b'\'') {
                        normalized = normalized[1..normalized.len() - 1].to_string();
                    }
                }
                if !normalized.is_empty() {
                    description = Some(normalized);
                }
            }
        }
    }
    None
}

fn discover_skills_in_dir(dir: &Path, source: &str) -> Vec<SkillSearchItem> {
    if !dir.exists() {
        return Vec::new();
    }

    let read_dir = match fs::read_dir(dir) {
        Ok(value) => value,
        Err(_) => return Vec::new(),
    };
    let mut skills = Vec::new();

    for entry in read_dir.flatten() {
        let path = entry.path();
        // Follow symlinks here so project-native skills created as links still
        // show up in the list and behave the same as real directories/files.
        let metadata = match fs::metadata(&path) {
            Ok(value) => value,
            Err(_) => continue,
        };

        if metadata.is_dir() {
            let skill_doc = path.join("SKILL.md");
            let skill_metadata = match fs::metadata(&skill_doc) {
                Ok(value) => value,
                Err(_) => continue,
            };
            if !skill_metadata.is_file() || skill_metadata.len() > MAX_SKILL_FILE_BYTES {
                continue;
            }
            let Some(name) = path
                .file_name()
                .and_then(|value| value.to_str())
                .map(str::to_string)
            else {
                continue;
            };
            skills.push(SkillSearchItem {
                name,
                path: skill_doc.to_string_lossy().to_string(),
                source: source.to_string(),
                description: extract_skill_description(&skill_doc),
            });
            continue;
        }

        if !metadata.is_file() || metadata.len() > MAX_SKILL_FILE_BYTES {
            continue;
        }
        let is_markdown = path
            .extension()
            .and_then(|value| value.to_str())
            .map(|value| value.eq_ignore_ascii_case("md"))
            .unwrap_or(false);
        if !is_markdown {
            continue;
        }
        let Some(name) = path
            .file_stem()
            .and_then(|value| value.to_str())
            .map(str::to_string)
        else {
            continue;
        };
        skills.push(SkillSearchItem {
            name,
            path: path.to_string_lossy().to_string(),
            source: source.to_string(),
            description: extract_skill_description(&path),
        });
    }

    skills.sort_by(|left, right| left.name.cmp(&right.name));
    skills
}

fn discover_workspace_skills(directory: &Path) -> Vec<SkillSearchItem> {
    let mut merged = Vec::new();
    let mut seen = HashSet::new();
    let global_claude =
        resolve_optional_agent_home("CLAUDE_HOME", ".claude").map(|home| home.join("skills"));
    let global_codex =
        resolve_optional_agent_home("CODEX_HOME", ".codex").map(|home| home.join("skills"));
    let global_gemini =
        resolve_optional_agent_home("GEMINI_HOME", ".gemini").map(|home| home.join("skills"));
    let global_agents =
        resolve_optional_agent_home("AGENTS_HOME", ".agents").map(|home| home.join("skills"));

    let mut sources: Vec<(PathBuf, &str)> = vec![
        (
            directory.join(".claude").join("skills"),
            SKILL_SOURCE_PROJECT_CLAUDE,
        ),
        (
            directory.join(".codex").join("skills"),
            SKILL_SOURCE_PROJECT_CODEX,
        ),
        (
            directory.join(".gemini").join("skills"),
            SKILL_SOURCE_PROJECT_GEMINI,
        ),
        (
            directory.join(".agents").join("skills"),
            SKILL_SOURCE_PROJECT_AGENTS,
        ),
    ];
    if let Some(path) = global_claude {
        sources.push((path, SKILL_SOURCE_GLOBAL_CLAUDE));
    }
    if let Some(path) = global_codex.clone() {
        sources.push((path, SKILL_SOURCE_GLOBAL_CODEX));
    }
    if let Some(path) = global_codex.map(|path| path.join(".system")) {
        sources.push((path, SKILL_SOURCE_GLOBAL_CODEX_SYSTEM));
    }
    if let Some(path) = global_gemini {
        sources.push((path, SKILL_SOURCE_GLOBAL_GEMINI));
    }
    if let Some(path) = global_agents {
        sources.push((path, SKILL_SOURCE_GLOBAL_AGENTS));
    }

    for (dir, source) in sources {
        for skill in discover_skills_in_dir(&dir, source) {
            let normalized = normalize_skill_name(&skill.name);
            if !seen.insert(normalized) {
                continue;
            }
            merged.push(skill);
        }
    }

    merged.sort_by(|left, right| left.name.cmp(&right.name));
    merged
}

fn extract_explicit_skill_names(prompt: &str) -> Vec<String> {
    let mut found = Vec::new();
    let mut seen = HashSet::new();
    let chars = prompt.char_indices().collect::<Vec<_>>();

    let is_boundary = |ch: char| {
        ch.is_whitespace()
            || matches!(
                ch,
                '(' | ')'
                    | '['
                    | ']'
                    | '{'
                    | '}'
                    | '<'
                    | '>'
                    | '"'
                    | '\''
                    | '`'
                    | ','
                    | '.'
                    | ':'
                    | ';'
                    | '!'
                    | '?'
                    | '，'
                    | '。'
                    | '：'
                    | '；'
                    | '！'
                    | '？'
                    | '、'
            )
    };
    let is_skill_char = |ch: char| ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.');

    let mut index = 0usize;
    while index < chars.len() {
        let (byte_index, ch) = chars[index];
        if ch != '$' {
            index += 1;
            continue;
        }
        let previous = if index == 0 {
            None
        } else {
            Some(chars[index - 1].1)
        };
        if previous.is_some_and(|value| !is_boundary(value)) {
            index += 1;
            continue;
        }

        let mut next_index = index + 1;
        let mut token = String::new();
        while next_index < chars.len() {
            let current = chars[next_index].1;
            if !is_skill_char(current) {
                break;
            }
            token.push(current);
            next_index += 1;
        }

        if !token.is_empty() {
            let normalized = normalize_skill_name(&token);
            if seen.insert(normalized) {
                found.push(token);
            }
            index = next_index;
            continue;
        }

        let _ = byte_index;
        index += 1;
    }

    found
}

fn skill_source_label(source: &str) -> &'static str {
    match source {
        SKILL_SOURCE_PROJECT_CLAUDE => "项目 Claude",
        SKILL_SOURCE_PROJECT_CODEX => "项目 Codex",
        SKILL_SOURCE_PROJECT_GEMINI => "项目 Gemini",
        SKILL_SOURCE_PROJECT_AGENTS => "项目 Agents",
        SKILL_SOURCE_GLOBAL_CLAUDE => "全局 Claude",
        SKILL_SOURCE_GLOBAL_CODEX => "全局 Codex",
        SKILL_SOURCE_GLOBAL_CODEX_SYSTEM => "全局 Codex System",
        SKILL_SOURCE_GLOBAL_GEMINI => "全局 Gemini",
        SKILL_SOURCE_GLOBAL_AGENTS => "全局 Agents",
        _ => "技能仓库",
    }
}

fn inject_skills_into_prompt(
    workspace_root: &str,
    prompt: &str,
) -> CommandResult<SkillPromptInjection> {
    let skill_names = extract_explicit_skill_names(prompt);
    if skill_names.is_empty() {
        return Ok(SkillPromptInjection {
            prompt: prompt.to_string(),
            applied_skills: Vec::new(),
        });
    }

    let skills = discover_workspace_skills(Path::new(workspace_root));
    let skill_map = skills
        .into_iter()
        .map(|skill| (normalize_skill_name(&skill.name), skill))
        .collect::<HashMap<_, _>>();

    let mut enabled_sections = Vec::new();
    let mut applied_skills = Vec::new();
    for skill_name in skill_names {
        let normalized = normalize_skill_name(&skill_name);
        let Some(skill) = skill_map.get(&normalized) else {
            continue;
        };
        let content = fs::read_to_string(&skill.path).unwrap_or_default();
        if content.trim().is_empty() {
            continue;
        }
        enabled_sections.push(format!(
            "## Skill: {}\n来源: {}\n路径: {}\n\n{}",
            skill.name,
            skill.source,
            skill.path,
            content.trim()
        ));
        applied_skills.push(AppliedSkillInfo {
            name: skill.name.clone(),
            path: skill.path.clone(),
            source: skill.source.clone(),
            description: skill.description.clone(),
        });
    }

    if enabled_sections.is_empty() {
        return Ok(SkillPromptInjection {
            prompt: prompt.to_string(),
            applied_skills: Vec::new(),
        });
    }

    Ok(SkillPromptInjection {
        prompt: format!(
            "以下是用户在本轮消息中显式启用的技能。请把这些技能视为补充执行说明；如果技能内容与用户当前请求冲突，以用户当前请求为准。\n\n{}\n\n---\n\n用户原始请求：\n{}",
            enabled_sections.join("\n\n"),
            prompt
        ),
        applied_skills,
    })
}

fn resolve_skill_file_for_workspace(
    workspace_root: &Path,
    requested_path: &str,
) -> CommandResult<PathBuf> {
    let requested = PathBuf::from(requested_path.trim());
    if requested.as_os_str().is_empty() {
        return Err(BackendCommandError::new("技能路径不能为空"));
    }

    let canonical_requested = requested
        .canonicalize()
        .map_err(|_| BackendCommandError::new("技能文件不存在"))?;

    let skills = discover_workspace_skills(workspace_root);
    let allowed = skills.iter().any(|skill| {
        PathBuf::from(&skill.path)
            .canonicalize()
            .map(|path| path == canonical_requested)
            .unwrap_or(false)
    });

    if !allowed {
        return Err(BackendCommandError::new("技能文件不在允许范围内"));
    }

    Ok(canonical_requested)
}

fn skill_identity_from_path(skill_path: &Path) -> Option<(String, bool)> {
    let file_name = skill_path.file_name()?.to_str()?;
    if file_name.eq_ignore_ascii_case("SKILL.md") {
        let id = skill_path.parent()?.file_name()?.to_str()?.to_string();
        return Some((id, true));
    }

    let is_markdown = skill_path
        .extension()
        .and_then(|value| value.to_str())
        .map(|value| value.eq_ignore_ascii_case("md"))
        .unwrap_or(false);
    if !is_markdown {
        return None;
    }
    let id = skill_path.file_stem()?.to_str()?.to_string();
    Some((id, false))
}

fn project_agent_skills_root(workspace_root: &Path, agent_type: &str) -> Option<PathBuf> {
    match agent_type {
        "codex-cli" => Some(workspace_root.join(".codex").join("skills")),
        "claude-code" => Some(workspace_root.join(".claude").join("skills")),
        "gemini-cli" => Some(workspace_root.join(".gemini").join("skills")),
        _ => None,
    }
}

fn copied_skill_marker_path(target_path: &Path) -> PathBuf {
    if target_path.is_dir() {
        target_path.join(".repoverge-source")
    } else {
        PathBuf::from(format!(
            "{}.repoverge-source",
            target_path.to_string_lossy()
        ))
    }
}

fn remove_path_entry(path: &Path) -> CommandResult<()> {
    if !path.exists() {
        return Ok(());
    }
    let metadata = fs::symlink_metadata(path)?;
    if metadata.file_type().is_symlink() {
        if fs::remove_file(path).is_err() {
            fs::remove_dir(path)?;
        }
        return Ok(());
    }
    if metadata.is_dir() {
        fs::remove_dir_all(path)?;
    } else {
        fs::remove_file(path)?;
    }
    Ok(())
}

fn copy_dir_recursive(source: &Path, target: &Path) -> CommandResult<()> {
    fs::create_dir_all(target)?;
    for entry in fs::read_dir(source)? {
        let entry = entry?;
        let source_path = entry.path();
        let target_path = target.join(entry.file_name());
        let metadata = fs::symlink_metadata(&source_path)?;
        if metadata.file_type().is_symlink() {
            continue;
        }
        if metadata.is_dir() {
            copy_dir_recursive(&source_path, &target_path)?;
        } else {
            if let Some(parent) = target_path.parent() {
                fs::create_dir_all(parent)?;
            }
            fs::copy(&source_path, &target_path)?;
        }
    }
    Ok(())
}

fn paths_match(left: &Path, right: &Path) -> bool {
    left.canonicalize().ok() == right.canonicalize().ok()
}

fn compute_skill_target_path(
    skill_path: &Path,
    workspace_root: &Path,
    agent_type: &str,
) -> CommandResult<PathBuf> {
    let target_root = project_agent_skills_root(workspace_root, agent_type)
        .ok_or_else(|| BackendCommandError::new("不支持的 agent 类型"))?;
    let (skill_id, source_is_directory_layout) = skill_identity_from_path(skill_path)
        .ok_or_else(|| BackendCommandError::new("无法识别技能格式"))?;
    let target = if agent_type == "codex-cli" && !source_is_directory_layout {
        target_root.join(format!("{skill_id}.md"))
    } else {
        target_root.join(skill_id)
    };
    Ok(target)
}

fn skill_link_status_for_agent(
    workspace_root: &Path,
    source_file_path: &Path,
    agent_type: &str,
) -> CommandResult<SkillAgentLinkStatus> {
    let target_path = compute_skill_target_path(source_file_path, workspace_root, agent_type)?;
    let source_file_canonical = source_file_path.canonicalize().ok();
    let source_dir_canonical = source_file_path
        .parent()
        .and_then(|path| path.canonicalize().ok());
    let mut enabled = false;
    let mut mode = "disabled".to_string();

    if target_path.exists() {
        if paths_match(&target_path, source_file_path)
            || source_dir_canonical
                .as_ref()
                .is_some_and(|path| paths_match(&target_path, path))
        {
            enabled = true;
            mode = "native".to_string();
        } else {
            let metadata = fs::symlink_metadata(&target_path)?;
            if metadata.file_type().is_symlink() {
                let resolved = target_path.canonicalize().ok();
                if source_dir_canonical.is_some() && resolved == source_dir_canonical {
                    enabled = true;
                    mode = "symlink".to_string();
                } else if source_file_canonical.is_some() && resolved == source_file_canonical {
                    enabled = true;
                    mode = "symlink".to_string();
                }
            } else {
                let marker_path = copied_skill_marker_path(&target_path);
                if let Ok(marker) = fs::read_to_string(&marker_path) {
                    let marker_value = marker.trim().to_string();
                    if source_file_canonical
                        .as_ref()
                        .map(|path| path.to_string_lossy().to_string())
                        .is_some_and(|path| path == marker_value)
                    {
                        enabled = true;
                        mode = "copied".to_string();
                    }
                }
            }
        }
    }

    Ok(SkillAgentLinkStatus {
        agent_type: agent_type.to_string(),
        enabled,
        mode,
        target_path: target_path.to_string_lossy().to_string(),
        source_path: source_file_canonical.map(|path| path.to_string_lossy().to_string()),
    })
}

fn sync_skill_to_agent(
    workspace_root: &Path,
    source_file_path: &Path,
    agent_type: &str,
) -> CommandResult<SkillAgentLinkStatus> {
    let target_path = compute_skill_target_path(source_file_path, workspace_root, agent_type)?;
    if let Some(parent) = target_path.parent() {
        fs::create_dir_all(parent)?;
    }

    let status = skill_link_status_for_agent(workspace_root, source_file_path, agent_type)?;
    if status.enabled {
        return Ok(status);
    }

    if target_path.exists() {
        return Err(BackendCommandError::new(
            "目标技能路径已存在，请先移除或改名",
        ));
    }

    let source_is_directory_layout = skill_identity_from_path(source_file_path)
        .map(|(_, is_dir)| is_dir)
        .unwrap_or(false);
    let source_dir_path = source_file_path.parent().unwrap_or(source_file_path);

    #[cfg(unix)]
    {
        use std::os::unix::fs::symlink;

        if source_is_directory_layout {
            symlink(source_dir_path, &target_path)?;
        } else if agent_type == "codex-cli" {
            symlink(source_file_path, &target_path)?;
        } else {
            fs::create_dir_all(&target_path)?;
            symlink(source_file_path, &target_path.join("SKILL.md"))?;
        }
    }

    #[cfg(windows)]
    {
        if source_is_directory_layout {
            copy_dir_recursive(source_dir_path, &target_path)?;
            fs::write(
                copied_skill_marker_path(&target_path),
                source_file_path
                    .canonicalize()?
                    .to_string_lossy()
                    .to_string(),
            )?;
        } else if agent_type == "codex-cli" {
            fs::copy(source_file_path, &target_path)?;
            fs::write(
                copied_skill_marker_path(&target_path),
                source_file_path
                    .canonicalize()?
                    .to_string_lossy()
                    .to_string(),
            )?;
        } else {
            fs::create_dir_all(&target_path)?;
            let target_file = target_path.join("SKILL.md");
            fs::copy(source_file_path, &target_file)?;
            fs::write(
                copied_skill_marker_path(&target_path),
                source_file_path
                    .canonicalize()?
                    .to_string_lossy()
                    .to_string(),
            )?;
        }
    }

    skill_link_status_for_agent(workspace_root, source_file_path, agent_type)
}

fn remove_skill_from_agent(
    workspace_root: &Path,
    source_file_path: &Path,
    agent_type: &str,
) -> CommandResult<SkillAgentLinkStatus> {
    let target_path = compute_skill_target_path(source_file_path, workspace_root, agent_type)?;
    if paths_match(&target_path, source_file_path)
        || source_file_path
            .parent()
            .is_some_and(|parent| paths_match(&target_path, parent))
    {
        return Err(BackendCommandError::new(
            "当前技能已经直接位于目标原生目录中，不能通过这里移除源文件",
        ));
    }
    remove_path_entry(&target_path)?;
    let marker_path = copied_skill_marker_path(&target_path);
    let _ = remove_path_entry(&marker_path);
    skill_link_status_for_agent(workspace_root, source_file_path, agent_type)
}

fn format_time(time: SystemTime) -> String {
    let datetime = chrono::DateTime::<Utc>::from(time);
    datetime.to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

fn search_entries(root: &Path, query: &str) -> CommandResult<Vec<ProjectFileSearchItem>> {
    let normalized_query = query.trim().to_lowercase();
    if normalized_query.is_empty() {
        let mut items = Vec::new();
        for entry in fs::read_dir(root)? {
            let entry = entry?;
            let name = entry.file_name().to_string_lossy().to_string();
            if ignored_name(&name) {
                continue;
            }
            let file_type = entry.file_type()?;
            if file_type.is_dir() && ignored_directory_name(&name) {
                continue;
            }
            items.push(ProjectFileSearchItem {
                name,
                path: normalize_relative(root, &entry.path()),
                kind: if file_type.is_dir() {
                    "directory"
                } else {
                    "file"
                }
                .to_string(),
            });
        }
        items.sort_by(|a, b| match (a.kind.as_str(), b.kind.as_str()) {
            ("directory", "file") => std::cmp::Ordering::Less,
            ("file", "directory") => std::cmp::Ordering::Greater,
            _ => a.path.cmp(&b.path),
        });
        items.truncate(MAX_SEARCH_RESULTS);
        return Ok(items);
    }

    let mut queue = vec![(root.to_path_buf(), 0usize)];
    let mut visited = 0usize;
    let mut results: Vec<(ProjectFileSearchItem, i32)> = Vec::new();
    while let Some((current, depth)) = queue.pop() {
        if visited >= MAX_SEARCH_VISITED {
            break;
        }
        let read_dir = match fs::read_dir(&current) {
            Ok(iter) => iter,
            Err(_) => continue,
        };

        for entry in read_dir {
            let entry = match entry {
                Ok(entry) => entry,
                Err(_) => continue,
            };
            let name = entry.file_name().to_string_lossy().to_string();
            if ignored_name(&name) {
                continue;
            }
            let file_type = match entry.file_type() {
                Ok(file_type) => file_type,
                Err(_) => continue,
            };
            if file_type.is_symlink() {
                continue;
            }
            let absolute = entry.path();
            let relative = normalize_relative(root, &absolute);
            let kind = if file_type.is_dir() {
                "directory"
            } else {
                "file"
            }
            .to_string();
            let score = create_search_score(&normalized_query, &relative, &name);
            if score > 0 {
                results.push((
                    ProjectFileSearchItem {
                        name: name.clone(),
                        path: relative.clone(),
                        kind: kind.clone(),
                    },
                    score,
                ));
            }
            if file_type.is_dir() && !ignored_directory_name(&name) && depth + 1 < MAX_SEARCH_DEPTH
            {
                queue.push((absolute, depth + 1));
            }
            visited += 1;
            if visited >= MAX_SEARCH_VISITED {
                break;
            }
        }
    }

    results.sort_by(|(a, score_a), (b, score_b)| {
        score_b
            .cmp(score_a)
            .then_with(|| match (a.kind.as_str(), b.kind.as_str()) {
                ("directory", "file") => std::cmp::Ordering::Less,
                ("file", "directory") => std::cmp::Ordering::Greater,
                _ => a.path.cmp(&b.path),
            })
    });
    Ok(results
        .into_iter()
        .take(MAX_SEARCH_RESULTS)
        .map(|(item, _)| item)
        .collect())
}

fn normalize_status(status: char) -> &'static str {
    match status {
        '?' | 'A' => "A",
        'D' => "D",
        'R' | 'C' => "R",
        _ => "M",
    }
}

fn parse_status_porcelain(raw: &str) -> (Vec<GitFile>, Vec<GitFile>) {
    let mut working = Vec::new();
    let mut staged = Vec::new();
    for line in raw.lines() {
        if line.len() < 3 {
            continue;
        }
        let chars: Vec<char> = line.chars().collect();
        let x = chars[0];
        let y = chars[1];
        let raw_path = line[3..].trim();
        let path = raw_path
            .split(" -> ")
            .last()
            .unwrap_or(raw_path)
            .trim()
            .to_string();
        if x == '?' && y == '?' {
            working.push(GitFile {
                status: "A".into(),
                path,
                added_lines: 0,
                removed_lines: 0,
            });
            continue;
        }
        if x != ' ' {
            staged.push(GitFile {
                status: normalize_status(x).into(),
                path: path.clone(),
                added_lines: 0,
                removed_lines: 0,
            });
        }
        if y != ' ' {
            working.push(GitFile {
                status: normalize_status(y).into(),
                path,
                added_lines: 0,
                removed_lines: 0,
            });
        }
    }
    (working, staged)
}

fn parse_diff_name_status(raw: &str) -> Vec<GitFile> {
    raw.lines()
        .filter_map(|line| {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                return None;
            }
            let mut parts = trimmed.split('\t');
            let status = parts.next()?.chars().next().unwrap_or('M');
            let remaining: Vec<&str> = parts.collect();
            let path = remaining.last().copied().unwrap_or("").trim().to_string();
            Some(GitFile {
                status: normalize_status(status).to_string(),
                path,
                added_lines: 0,
                removed_lines: 0,
            })
        })
        .collect()
}

fn parse_diff_numstat(raw: &str) -> HashMap<String, (usize, usize)> {
    raw.lines()
        .filter_map(|line| {
            let mut parts = line.splitn(3, '\t');
            let added_raw = parts.next()?.trim();
            let removed_raw = parts.next()?.trim();
            let raw_path = parts.next()?.trim();
            if raw_path.is_empty() {
                return None;
            }

            let path = raw_path
                .split(" -> ")
                .last()
                .unwrap_or(raw_path)
                .trim()
                .to_string();
            let added_lines = added_raw.parse::<usize>().unwrap_or(0);
            let removed_lines = removed_raw.parse::<usize>().unwrap_or(0);
            Some((path, (added_lines, removed_lines)))
        })
        .collect()
}

fn apply_numstat(mut files: Vec<GitFile>, stats: &HashMap<String, (usize, usize)>) -> Vec<GitFile> {
    files.iter_mut().for_each(|file| {
        if let Some((added_lines, removed_lines)) = stats.get(&file.path) {
            file.added_lines = *added_lines;
            file.removed_lines = *removed_lines;
        }
    });
    files
}

fn get_base_branch(directory: &str) -> String {
    let remote_head =
        run_git_allow_failure(directory, &["symbolic-ref", "refs/remotes/origin/HEAD"]);
    let remote = remote_head.trim().replace("refs/remotes/origin/", "");
    if !remote.is_empty() {
        return remote;
    }
    let locals = run_git_allow_failure(
        directory,
        &[
            "branch",
            "--list",
            "main",
            "master",
            "--format=%(refname:short)",
        ],
    );
    locals
        .lines()
        .find(|line| !line.trim().is_empty())
        .unwrap_or("main")
        .trim()
        .to_string()
}

fn resolve_status_target_branch(
    directory: &str,
    explicit_target_branch: Option<&str>,
    task_id: Option<&str>,
) -> CommandResult<String> {
    if let Some(branch) = explicit_target_branch
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        return Ok(branch.to_string());
    }

    if let Some(task_id) = task_id.map(str::trim).filter(|value| !value.is_empty()) {
        let conn = open_db()?;
        let stored_target_branch = conn
            .prepare("SELECT target_branch FROM tasks WHERE id = ?")?
            .query_row([task_id], |row| row.get::<_, Option<String>>(0))
            .optional()?
            .flatten()
            .unwrap_or_default();
        let branch = stored_target_branch.trim();
        if !branch.is_empty() {
            return Ok(branch.to_string());
        }
    }

    Ok(get_base_branch(directory))
}

fn resolve_diff_base(directory: &str, target_branch: &str) -> String {
    let normalized_target = target_branch.trim();
    if normalized_target.is_empty() {
        return String::new();
    }

    let merge_base = run_git_allow_failure(directory, &["merge-base", normalized_target, "HEAD"])
        .trim()
        .to_string();
    if !merge_base.is_empty() {
        merge_base
    } else {
        normalized_target.to_string()
    }
}

fn get_project_root(directory: &str) -> String {
    let common_dir = run_git_allow_failure(
        directory,
        &["rev-parse", "--path-format=absolute", "--git-common-dir"],
    )
    .trim()
    .to_string();
    if !common_dir.is_empty() {
        return Path::new(&common_dir)
            .parent()
            .map(|path| path.to_string_lossy().to_string())
            .unwrap_or_else(|| directory.to_string());
    }

    let top_level = run_git_allow_failure(
        directory,
        &["rev-parse", "--path-format=absolute", "--show-toplevel"],
    )
    .trim()
    .to_string();
    if top_level.is_empty() {
        directory.to_string()
    } else {
        top_level
    }
}

fn get_merge_worktree_root(project_root: &str) -> PathBuf {
    let base_name = Path::new(project_root)
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("project")
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | '-') {
                ch
            } else {
                '-'
            }
        })
        .collect::<String>();
    Path::new(project_root)
        .parent()
        .unwrap_or_else(|| Path::new(project_root))
        .join(format!(".{base_name}-merge-worktrees"))
}

fn list_worktrees(directory: &str) -> Vec<(String, Option<String>)> {
    let raw = run_git_allow_failure(directory, &["worktree", "list", "--porcelain"]);
    raw.trim()
        .split("\n\n")
        .filter(|block| !block.trim().is_empty())
        .filter_map(|block| {
            let mut worktree_path = String::new();
            let mut branch = None;
            for line in block.lines() {
                if let Some(value) = line.strip_prefix("worktree ") {
                    worktree_path = value.trim().to_string();
                } else if let Some(value) = line.strip_prefix("branch ") {
                    branch = Some(value.trim().replace("refs/heads/", ""));
                }
            }
            if worktree_path.is_empty() {
                None
            } else {
                Some((worktree_path, branch))
            }
        })
        .collect()
}

fn resolve_target_branch_name(directory: &str, branch: &str) -> CommandResult<String> {
    let trimmed = branch.trim();
    if trimmed.is_empty() {
        return Err(BackendCommandError::new("branch required"));
    }

    if let Some(local_name) = trimmed.strip_prefix("origin/") {
        let has_local_branch = !run_git_allow_failure(directory, &["branch", "--list", local_name])
            .trim()
            .is_empty();
        if has_local_branch {
            return Ok(local_name.to_string());
        }
        return Err(BackendCommandError::new(
            "目标分支是远端分支，请先在项目中创建对应的本地分支",
        ));
    }

    Ok(trimmed.to_string())
}

fn resolve_sync_source_branch(directory: &str, branch: &str) -> CommandResult<String> {
    let trimmed = branch.trim();
    if trimmed.is_empty() {
        return Err(BackendCommandError::new("branch required"));
    }

    let ref_exists = run_git(directory, &["rev-parse", "--verify", trimmed]).is_ok()
        || run_git(directory, &["rev-parse", "--verify", &format!("refs/heads/{trimmed}")]).is_ok()
        || run_git(directory, &["rev-parse", "--verify", &format!("refs/remotes/{trimmed}")]).is_ok();
    if ref_exists {
        return Ok(trimmed.to_string());
    }

    Err(BackendCommandError::new("目标分支不存在或不可用"))
}

fn find_target_worktree(directory: &str, branch: &str) -> CommandResult<(String, Option<String>)> {
    let target_branch = resolve_target_branch_name(directory, branch)?;
    let worktree = list_worktrees(directory)
        .into_iter()
        .find(|(_, worktree_branch)| worktree_branch.as_deref() == Some(target_branch.as_str()))
        .map(|(path, _)| path);
    Ok((target_branch, worktree))
}

fn ensure_target_merge_worktree(
    directory: &str,
    branch: &str,
) -> CommandResult<(String, String, bool, String)> {
    let project_root = get_project_root(directory);
    let (target_branch, worktree) = find_target_worktree(directory, branch)?;
    if let Some(worktree_path) = worktree {
        return Ok((target_branch, worktree_path, false, project_root));
    }

    let merge_root = get_merge_worktree_root(&project_root);
    fs::create_dir_all(&merge_root)?;
    let merge_path = merge_root.join(slugify(&target_branch, 48));
    let merge_path_str = merge_path.to_string_lossy().to_string();
    run_git(
        &project_root,
        &["worktree", "add", &merge_path_str, &target_branch],
    )?;
    Ok((target_branch, merge_path_str, true, project_root))
}

fn cleanup_temporary_merge_worktree(project_root: &str, worktree_path: &str) {
    let _ = run_git(
        project_root,
        &["worktree", "remove", "--force", worktree_path],
    );
}

fn parse_branch_block(block: &str, scope: &str) -> Option<GitBranchInfo> {
    let mut name = None;
    let mut upstream = String::new();
    let mut last_commit_unix = None;
    let mut is_current = false;
    for line in block.lines() {
        if let Some(value) = line.strip_prefix("refname:") {
            name = Some(value.trim().to_string());
        } else if let Some(value) = line.strip_prefix("upstream:") {
            upstream = value.trim().to_string();
        } else if let Some(value) = line.strip_prefix("HEAD:") {
            is_current = value.trim() == "*";
        } else if let Some(value) = line.strip_prefix("committerdate:unix:") {
            last_commit_unix = value.trim().parse::<i64>().ok();
        }
    }
    name.map(|name| GitBranchInfo {
        name,
        upstream,
        is_current,
        last_commit_unix,
        scope: scope.to_string(),
    })
}

fn list_branches(directory: &str, refs: &str, scope: &str) -> Vec<GitBranchInfo> {
    let format = "%(refname:short)%00%(upstream:short)%00%(if)%(HEAD)%(then)*%(else)%(end)%00%(committerdate:unix)";
    let raw = run_git_allow_failure(
        directory,
        &[
            "for-each-ref",
            refs,
            "--sort=-committerdate",
            "--format",
            format,
        ],
    );
    raw.lines()
        .filter_map(|line| {
            let parts: Vec<&str> = line.split('\0').collect();
            if parts.len() < 4 {
                return None;
            }
            Some(GitBranchInfo {
                name: parts[0].trim().to_string(),
                upstream: parts[1].trim().to_string(),
                is_current: parts[2].trim() == "*",
                last_commit_unix: parts[3].trim().parse::<i64>().ok(),
                scope: scope.to_string(),
            })
        })
        .collect()
}

fn collect_git_branches(directory: &str) -> GitBranchesPayload {
    let current_branch = run_git_allow_failure(directory, &["rev-parse", "--abbrev-ref", "HEAD"])
        .trim()
        .to_string();
    let local_branches = list_branches(directory, "refs/heads", "local");
    let remote_branches = list_branches(directory, "refs/remotes", "remote");
    let recent_branches = local_branches.iter().cloned().take(8).collect::<Vec<_>>();

    GitBranchesPayload {
        current_branch,
        recent_branches,
        local_branches,
        remote_branches,
    }
}

fn collect_git_status(
    input: &GitStatusInput,
    include_branches: bool,
) -> CommandResult<GitStatusPayload> {
    let conn = open_db()?;
    let settings = read_git_settings(&conn)?;
    let _ = sync_git_ignore_settings_for_directory(&input.directory, &settings)?;
    let current_branch =
        run_git_allow_failure(&input.directory, &["rev-parse", "--abbrev-ref", "HEAD"])
            .trim()
            .to_string();
    let base_branch = resolve_status_target_branch(
        &input.directory,
        input.target_branch.as_deref(),
        input.task_id.as_deref(),
    )?;
    let diff_base = resolve_diff_base(&input.directory, &base_branch);
    let merge_in_progress = Path::new(&input.directory)
        .join(".git")
        .join("MERGE_HEAD")
        .exists();
    let short_stat = run_git_allow_failure(&input.directory, &["diff", "--shortstat"])
        .trim()
        .to_string();
    let status_porcelain = run_git_allow_failure(&input.directory, &["status", "--porcelain"]);
    let (working_files, staged_files) = parse_status_porcelain(&status_porcelain);
    let working_files = apply_numstat(
        working_files,
        &parse_diff_numstat(&run_git_allow_failure(
            &input.directory,
            &["diff", "--numstat"],
        )),
    );
    let staged_files = apply_numstat(
        staged_files,
        &parse_diff_numstat(&run_git_allow_failure(
            &input.directory,
            &["diff", "--numstat", "--cached"],
        )),
    );
    let committed_files = if diff_base.is_empty() {
        Vec::new()
    } else {
        apply_numstat(
            parse_diff_name_status(&run_git_allow_failure(
                &input.directory,
                &["diff", "--name-status", &diff_base],
            )),
            &parse_diff_numstat(&run_git_allow_failure(
                &input.directory,
                &["diff", "--numstat", &diff_base],
            )),
        )
    };
    let commits_raw = if base_branch.is_empty() {
        String::new()
    } else {
        run_git_allow_failure(
            &input.directory,
            &["log", "--format=%H\t%s", &format!("{base_branch}..HEAD")],
        )
    };
    let commits = commits_raw
        .lines()
        .filter_map(|line| {
            let mut parts = line.splitn(2, '\t');
            Some(GitCommitInfo {
                hash: parts.next()?.to_string(),
                message: parts.next().unwrap_or("").to_string(),
            })
        })
        .collect::<Vec<_>>();

    let (recent_branches, local_branches, remote_branches) = if include_branches {
        let branches = collect_git_branches(&input.directory);
        (
            branches.recent_branches,
            branches.local_branches,
            branches.remote_branches,
        )
    } else {
        (Vec::new(), Vec::new(), Vec::new())
    };

    Ok(GitStatusPayload {
        current_branch,
        base_branch,
        merge_in_progress,
        short_stat,
        committed_files,
        working_files,
        staged_files,
        commits,
        recent_branches,
        local_branches,
        remote_branches,
    })
}

fn infer_commit_type(title: &str, summary: &str) -> &'static str {
    let sample = format!("{title} {summary}");
    if regex_like(&sample, &["修复", "修正", "解决", "fix", "bug"]) {
        "fix"
    } else if regex_like(
        &sample,
        &[
            "新增",
            "添加",
            "实现",
            "支持",
            "创建",
            "add",
            "enable",
            "implement",
            "support",
            "create",
            "feat",
            "feature",
        ],
    ) {
        "feat"
    } else if regex_like(&sample, &["重构", "refactor"]) {
        "refactor"
    } else if regex_like(&sample, &["文档", "readme", "docs"]) {
        "docs"
    } else if regex_like(&sample, &["测试", "test"]) {
        "test"
    } else {
        "chore"
    }
}

fn regex_like(text: &str, needles: &[&str]) -> bool {
    let lower = text.to_lowercase();
    needles
        .iter()
        .any(|needle| lower.contains(&needle.to_lowercase()))
}

fn truncate_single_line(text: &str, max: usize) -> String {
    let normalized = text.split_whitespace().collect::<Vec<_>>().join(" ");
    normalized
        .chars()
        .take(max)
        .collect::<String>()
        .trim()
        .to_string()
}

fn looks_like_conventional_commit(text: &str) -> bool {
    let trimmed = text.trim();
    let Some((prefix, rest)) = trimmed.split_once(':') else {
        return false;
    };
    if rest.trim().is_empty() || prefix.trim().is_empty() || prefix.len() > 24 {
        return false;
    }
    if prefix.contains(' ') {
        return false;
    }
    prefix
        .chars()
        .all(|ch| ch.is_ascii_lowercase() || matches!(ch, '(' | ')' | '!' | '-'))
}

fn normalize_summary_candidate(text: &str, max: usize) -> String {
    truncate_single_line(&strip_markdown(text), max)
}

fn looks_like_english_summary(text: &str) -> bool {
    let trimmed = text.trim();
    if trimmed.is_empty() || trimmed.chars().any(is_cjk_char) {
        return false;
    }
    let ascii_letters = trimmed
        .chars()
        .filter(|ch| ch.is_ascii_alphabetic())
        .count();
    ascii_letters >= 3
}

fn is_cjk_char(ch: char) -> bool {
    matches!(
        ch as u32,
        0x4E00..=0x9FFF | 0x3400..=0x4DBF | 0x20000..=0x2A6DF | 0x2A700..=0x2B73F | 0x2B740..=0x2B81F
    )
}

fn is_generic_task_summary(text: &str) -> bool {
    let normalized = strip_markdown(text)
        .chars()
        .filter(|ch| !ch.is_whitespace() && !matches!(ch, '-' | '_' | '/' | '\\' | ':' | '#'))
        .collect::<String>()
        .to_lowercase();
    normalized.is_empty()
        || matches!(
            normalized.as_str(),
            "task" | "tasks" | "newtask" | "codextask" | "开发任务" | "任务"
        )
}

fn humanize_path_token(token: &str) -> String {
    token
        .trim()
        .trim_end_matches('/')
        .trim_end_matches('\\')
        .rsplit_once('.')
        .map(|(name, _)| name)
        .unwrap_or(token.trim())
        .replace(['-', '_'], " ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .trim()
        .to_string()
}

fn primary_changed_label(path: &str) -> String {
    let normalized = path.replace('\\', "/");
    let segments = normalized
        .split('/')
        .map(str::trim)
        .filter(|segment| !segment.is_empty())
        .collect::<Vec<_>>();
    let Some(last) = segments.last().copied() else {
        return "files".to_string();
    };
    let mut label = humanize_path_token(last);
    let lower = label.to_lowercase();
    if matches!(
        lower.as_str(),
        "index" | "page" | "layout" | "route" | "main" | "app" | "mod" | "lib"
    ) && segments.len() >= 2
    {
        label = humanize_path_token(segments[segments.len() - 2]);
    }
    label.if_empty_then("files")
}

fn file_scope_label(path: &str) -> String {
    let normalized = path.replace('\\', "/");
    let segments = normalized
        .split('/')
        .map(str::trim)
        .filter(|segment| !segment.is_empty())
        .collect::<Vec<_>>();
    if segments.is_empty() {
        return "files".to_string();
    }

    if segments.len() >= 3
        && segments[0] == "src"
        && matches!(segments[1], "components" | "lib" | "app")
    {
        return primary_changed_label(segments[2]);
    }

    if segments.len() >= 3 && segments[0] == "src-tauri" && segments[1] == "src" {
        return primary_changed_label(segments[2]);
    }

    if segments.len() >= 2 && matches!(segments[0], "docs" | "scripts" | ".github") {
        return humanize_path_token(segments[1]).if_empty_then("files");
    }

    primary_changed_label(path)
}

fn changed_scope_label(files: &[GitFile]) -> String {
    let mut seen = HashSet::new();
    let mut scopes = Vec::new();

    for file in files {
        if is_supporting_change_file(&file.path) && files.len() > 1 {
            continue;
        }
        let candidate = file_scope_label(&file.path).if_empty_then("files");
        if seen.insert(candidate.clone()) {
            scopes.push(candidate);
        }
        if scopes.len() >= 3 {
            break;
        }
    }

    match scopes.len() {
        0 => common_changed_area_label(files),
        1 => scopes[0].clone(),
        2 => format!("{} and {}", scopes[0], scopes[1]),
        _ => common_changed_area_label(files),
    }
}

fn is_supporting_change_file(path: &str) -> bool {
    let normalized = path.replace('\\', "/");
    let lower = normalized.to_lowercase();
    matches!(
        lower.as_str(),
        "package.json"
            | "package-lock.json"
            | "pnpm-lock.yaml"
            | "yarn.lock"
            | "cargo.lock"
            | "src-tauri/cargo.lock"
    )
}

fn common_changed_area_label(files: &[GitFile]) -> String {
    let paths = files
        .iter()
        .map(|file| file.path.replace('\\', "/").to_lowercase())
        .collect::<Vec<_>>();

    if paths.iter().any(|path| path.contains("chat-panel")) {
        return "chat outputs".to_string();
    }
    if paths.iter().any(|path| path.contains("git-panel")) {
        return "Git panel".to_string();
    }
    if paths.iter().any(|path| path.contains("terminal-panel")) {
        return "terminal panel".to_string();
    }
    if paths.iter().any(|path| path.starts_with("src/components/")) {
        return "UI components".to_string();
    }
    if paths.iter().any(|path| path.starts_with("src/app/")) {
        return "app pages".to_string();
    }
    if paths.iter().any(|path| path.starts_with("src/lib/")) {
        return "app logic".to_string();
    }
    if paths.iter().any(|path| path.starts_with("src-tauri/src/")) {
        return "backend logic".to_string();
    }
    if paths
        .iter()
        .any(|path| path == "package.json" || path.ends_with("lock.yaml") || path.ends_with(".lock"))
    {
        return "dependencies".to_string();
    }

    "project files".to_string()
}

fn summarize_changed_files_for_commit(files: &[GitFile]) -> String {
    if files.is_empty() {
        return "update project files".to_string();
    }

    if files.len() == 1 {
        let file = &files[0];
        let label = primary_changed_label(&file.path);
        let verb = match file.status.as_str() {
            "A" => "add",
            "D" => "remove",
            "R" => "rename",
            _ => "update",
        };
        return format!("{verb} {label}").if_empty_then("update project files");
    }

    let added = files.iter().filter(|file| file.status == "A").count();
    let removed = files.iter().filter(|file| file.status == "D").count();
    let renamed = files.iter().filter(|file| file.status == "R").count();
    let scope = changed_scope_label(files);

    if added == files.len() {
        format!("add {scope}")
    } else if removed == files.len() {
        format!("remove {scope}")
    } else if renamed == files.len() {
        format!("rename {scope} files")
    } else {
        format!("update {scope}")
    }
}

fn task_summary_candidate(task_title: &str, task_prompt: &str) -> Option<String> {
    let title_candidate = normalize_summary_candidate(task_title, 72);
    if looks_like_conventional_commit(&title_candidate) {
        return Some(title_candidate);
    }
    if looks_like_english_summary(&title_candidate) && !is_generic_task_summary(&title_candidate) {
        return Some(title_candidate);
    }

    let prompt_candidate = normalize_summary_candidate(&first_meaningful_line(task_prompt), 72);
    if looks_like_conventional_commit(&prompt_candidate) {
        return Some(prompt_candidate);
    }
    if looks_like_english_summary(&prompt_candidate) && !is_generic_task_summary(&prompt_candidate) {
        return Some(prompt_candidate);
    }

    None
}

fn build_git_change_summary(task_title: &str, task_prompt: &str, files: &[GitFile]) -> String {
    task_summary_candidate(task_title, task_prompt)
        .unwrap_or_else(|| summarize_changed_files_for_commit(files))
}

fn build_git_change_summary_for_directory(
    directory: &str,
    task_title: &str,
    task_prompt: &str,
    files: &[GitFile],
) -> String {
    if let Some(candidate) = task_summary_candidate(task_title, task_prompt) {
        return candidate;
    }

    summarize_git_diff_for_commit(directory, files)
        .unwrap_or_else(|| summarize_changed_files_for_commit(files))
}

fn summarize_git_diff_for_commit(directory: &str, files: &[GitFile]) -> Option<String> {
    let diff = run_git_allow_failure(
        directory,
        &["diff", "--cached", "--unified=0", "--no-ext-diff"],
    );
    let lower = diff.to_lowercase();
    if lower.trim().is_empty() {
        return None;
    }

    let scope = infer_diff_scope(files, &lower);
    if lower.contains("ansi-to-react")
        || lower.contains("ansioutput")
        || lower.contains("normalizeansi")
        || lower.contains("\\u001b")
        || lower.contains("\\x1b")
    {
        return Some(format!("add ANSI rendering for {scope}"));
    }

    if lower.contains("commit")
        && (lower.contains("summary")
            || lower.contains("message")
            || lower.contains("default_commit")
            || lower.contains("commit_message"))
    {
        return Some("improve automatic commit message summaries".to_string());
    }

    if lower.contains("refresh") {
        return Some(format!("fix refresh behavior in {scope}"));
    }

    if lower.contains("\"version\"") || lower.contains("version =") {
        if files.iter().any(|file| {
            let path = file.path.to_lowercase();
            path == "package.json"
                || path.ends_with("cargo.toml")
                || path.ends_with("tauri.conf.json")
        }) {
            return Some("bump app version".to_string());
        }
    }

    if let Some(dependency) = added_dependency_name(&diff) {
        if scope == "dependencies" {
            return Some(format!("add {dependency} dependency"));
        }
        return Some(format!("add {dependency} support to {scope}"));
    }

    let verb = infer_change_verb(files);
    Some(format!("{verb} {scope}"))
}

fn infer_diff_scope(files: &[GitFile], diff_lower: &str) -> String {
    if diff_lower.contains("chat-panel") || files.iter().any(|file| file.path.contains("chat-panel")) {
        return "chat outputs".to_string();
    }
    if diff_lower.contains("git-panel") || files.iter().any(|file| file.path.contains("git-panel")) {
        return "Git panel".to_string();
    }
    if diff_lower.contains("terminal-panel")
        || files.iter().any(|file| file.path.contains("terminal-panel"))
    {
        return "terminal panel".to_string();
    }
    if diff_lower.contains("backend.rs") || files.iter().any(|file| file.path.ends_with("backend.rs")) {
        return "backend logic".to_string();
    }

    changed_scope_label(files)
}

fn added_dependency_name(diff: &str) -> Option<String> {
    diff.lines()
        .filter_map(|line| line.strip_prefix('+'))
        .map(str::trim)
        .filter(|line| line.starts_with('"') && line.contains("\":"))
        .filter_map(|line| line.trim_start_matches('"').split_once('"').map(|(name, _)| name))
        .find(|name| {
            !matches!(
                *name,
                "name"
                    | "version"
                    | "private"
                    | "scripts"
                    | "dependencies"
                    | "devDependencies"
                    | "packageManager"
            )
        })
        .map(str::to_string)
}

fn infer_change_verb(files: &[GitFile]) -> &'static str {
    if files.is_empty() {
        return "update";
    }

    let added = files.iter().filter(|file| file.status == "A").count();
    let removed = files.iter().filter(|file| file.status == "D").count();
    let renamed = files.iter().filter(|file| file.status == "R").count();
    if added == files.len() {
        "add"
    } else if removed == files.len() {
        "remove"
    } else if renamed == files.len() {
        "rename"
    } else {
        "update"
    }
}

fn build_change_short_stat(files: &[GitFile]) -> String {
    if files.is_empty() {
        return String::new();
    }

    let added_lines = files.iter().map(|file| file.added_lines).sum::<usize>();
    let removed_lines = files.iter().map(|file| file.removed_lines).sum::<usize>();
    let mut parts = vec![format!("{} files changed", files.len())];
    if added_lines > 0 {
        parts.push(format!("+{added_lines}"));
    }
    if removed_lines > 0 {
        parts.push(format!("-{removed_lines}"));
    }
    parts.join(", ")
}

fn build_default_commit_message(
    directory: &str,
    task_title: &str,
    task_prompt: &str,
    files: &[GitFile],
) -> String {
    let summary = build_git_change_summary_for_directory(directory, task_title, task_prompt, files);
    if looks_like_conventional_commit(&summary) {
        return truncate_single_line(&summary, 72);
    }

    let file_sample = files
        .iter()
        .map(|file| file.path.as_str())
        .collect::<Vec<_>>()
        .join(" ");
    let commit_type = infer_commit_type(
        &format!("{task_title} {task_prompt} {file_sample}"),
        &summary,
    );
    truncate_single_line(&format!("{commit_type}: {summary}"), 72)
}

fn title_case_summary(text: &str) -> String {
    let trimmed = text.trim();
    let mut chars = trimmed.chars();
    let Some(first) = chars.next() else {
        return String::new();
    };
    let mut result = first.to_uppercase().collect::<String>();
    result.push_str(chars.as_str());
    result
}

fn parse_claude_line(
    task_id: &str,
    workspace_root: &str,
    line: &str,
    state: &SharedRuntimeState,
) -> CommandResult<()> {
    let parsed = match serde_json::from_str::<Value>(line) {
        Ok(value) => value,
        Err(_) => return Ok(()),
    };

    if parsed.get("type").and_then(Value::as_str) == Some("system")
        && parsed.get("subtype").and_then(Value::as_str) == Some("init")
    {
        if let Some(session_id) = parsed.get("session_id").and_then(Value::as_str) {
            let conn = open_db()?;
            upsert_agent_session(
                &conn,
                task_id,
                "claude-code",
                session_id,
                Some(workspace_root),
            )?;
        }
        return Ok(());
    }

    if let Some((event_type, payload)) = extract_acp_style_event(&parsed) {
        let mut state = state
            .lock()
            .map_err(|_| BackendCommandError::new("assistant state lock poisoned"))?;
        if handle_acp_style_runtime_event(&mut state, &event_type, &payload, "claude-code") {
            return Ok(());
        }
    }

    if parsed.get("type").and_then(Value::as_str) == Some("stream_event") {
        let event = parsed.get("event").cloned().unwrap_or(Value::Null);
        let delta = event.get("delta").cloned().unwrap_or(Value::Null);
        let mut state = state
            .lock()
            .map_err(|_| BackendCommandError::new("assistant state lock poisoned"))?;
        if delta.get("type").and_then(Value::as_str) == Some("thinking_delta") {
            if let Some(thinking) = delta.get("thinking").and_then(Value::as_str) {
                state.has_claude_thinking_deltas = true;
                state.thinking.push_str(thinking);
                emit_runtime_stream_event(
                    &mut state,
                    RuntimeStreamEventData::Thinking {
                        text: thinking.to_string(),
                    },
                );
                sync_thinking_event(&mut state);
            }
        } else if delta.get("type").and_then(Value::as_str) == Some("text_delta") {
            if let Some(text) = delta.get("text").and_then(Value::as_str) {
                state.has_claude_text_deltas = true;
                state.content.push_str(text);
                append_text_event(&mut state, text, false);
            }
        }
        return Ok(());
    }

    if parsed.get("type").and_then(Value::as_str) == Some("assistant") {
        let content = parsed
            .get("message")
            .and_then(|message| message.get("content"))
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let mut state = state
            .lock()
            .map_err(|_| BackendCommandError::new("assistant state lock poisoned"))?;
        for block in content {
            match block.get("type").and_then(Value::as_str) {
                Some("thinking") if !state.has_claude_thinking_deltas => {
                    if let Some(thinking) = block.get("thinking").and_then(Value::as_str) {
                        state.thinking.push_str(thinking);
                        emit_runtime_stream_event(
                            &mut state,
                            RuntimeStreamEventData::Thinking {
                                text: thinking.to_string(),
                            },
                        );
                        sync_thinking_event(&mut state);
                    }
                }
                Some("text") if !state.has_claude_text_deltas => {
                    if let Some(text) = block.get("text").and_then(Value::as_str) {
                        state.content.push_str(text);
                        append_text_event(&mut state, text, false);
                    }
                }
                Some("tool_use") => {
                    break_active_text_event(&mut state);
                    let tool_name = block.get("name").and_then(Value::as_str).unwrap_or("工具");
                    let tool_call_id = block
                        .get("id")
                        .and_then(Value::as_str)
                        .map(ToString::to_string)
                        .unwrap_or_else(|| next_runtime_event_id(&mut state, "tool"));
                    upsert_runtime_tool_use_event(
                        &mut state,
                        format!("tool-use-{tool_call_id}"),
                        tool_name.to_string(),
                        Some("tool use".to_string()),
                        "pending".to_string(),
                        value_to_display_text(block.get("input"), 4000),
                        Some(tool_call_id),
                        extract_parent_tool_call_id(&block),
                        Some(tool_name.to_string()),
                        Some("tool_use".to_string()),
                        Some("claude-code".to_string()),
                    );
                }
                _ => {}
            }
        }
        return Ok(());
    }

    if parsed.get("type").and_then(Value::as_str) == Some("result") {
        let result = parsed.get("result").and_then(Value::as_str).unwrap_or("");
        let mut state = state
            .lock()
            .map_err(|_| BackendCommandError::new("assistant state lock poisoned"))?;
        if state.content.trim().is_empty() && !result.trim().is_empty() {
            state.content = result.to_string();
            append_text_event(&mut state, result, true);
        }
    }

    Ok(())
}

fn parse_codex_line(
    task_id: &str,
    workspace_root: &str,
    line: &str,
    state: &SharedRuntimeState,
) -> CommandResult<()> {
    let parsed = match serde_json::from_str::<Value>(line) {
        Ok(value) => value,
        Err(_) => {
            if !is_codex_protocol_noise_line(line) {
                let mut state = state
                    .lock()
                    .map_err(|_| BackendCommandError::new("assistant state lock poisoned"))?;
                let prefix = if state.content.is_empty() { "" } else { "\n" };
                if !state.content.is_empty() {
                    state.content.push('\n');
                }
                state.content.push_str(line);
                append_text_event(&mut state, &format!("{prefix}{line}"), false);
            }
            return Ok(());
        }
    };

    match parsed.get("type").and_then(Value::as_str) {
        Some("thread.started") => {
            if let Some(thread_id) = parsed.get("thread_id").and_then(Value::as_str) {
                let conn = open_db()?;
                upsert_agent_session(&conn, task_id, "codex-cli", thread_id, Some(workspace_root))?;
            }
        }
        _ => {
            if let Some((event_type, payload)) = extract_acp_style_event(&parsed) {
                let mut state = state
                    .lock()
                    .map_err(|_| BackendCommandError::new("assistant state lock poisoned"))?;
                if handle_acp_style_runtime_event(&mut state, &event_type, &payload, "codex-cli") {
                    return Ok(());
                }
            }
        }
    }

    match parsed.get("type").and_then(Value::as_str) {
        Some("thread.started") => {}
        Some("item.started") => {
            let item = parsed.get("item").cloned().unwrap_or(Value::Null);
            let mut state = state
                .lock()
                .map_err(|_| BackendCommandError::new("assistant state lock poisoned"))?;
            match item.get("type").and_then(Value::as_str) {
                Some("command_execution") => {
                    break_active_text_event(&mut state);
                    let command_id = item
                        .get("id")
                        .and_then(Value::as_str)
                        .map(ToString::to_string)
                        .unwrap_or_else(|| next_runtime_event_id(&mut state, "command"));
                    let command = item
                        .get("command")
                        .and_then(Value::as_str)
                        .unwrap_or("命令");
                    upsert_runtime_command(
                        &mut state,
                        RuntimeTerminalCommand {
                            id: command_id.clone(),
                            command: command.to_string(),
                            description: Some("终端执行".to_string()),
                            stdout: None,
                            stderr: None,
                            exit_code: None,
                            status: "pending".to_string(),
                        },
                    );
                    upsert_runtime_event(
                        &mut state,
                        RuntimeChatEvent {
                            id: format!("command-{command_id}"),
                            kind: "command".to_string(),
                            title: "终端执行".to_string(),
                            summary: Some(command.to_string()),
                            status: "pending".to_string(),
                            command_id: Some(command_id),
                            file_change_id: None,
                            text: None,
                            detail: None,
                            output: None,
                            tool_call_id: None,
                            parent_tool_call_id: None,
                            tool_name: None,
                            tool_kind: None,
                            source: None,
                        },
                    );
                    push_progress_event(&mut state, &format!("执行命令: {command}"));
                }
                Some("file_change") => {
                    break_active_text_event(&mut state);
                    for (file_change_id, file_path, summary) in
                        extract_codex_file_change_entries(&item)
                    {
                        upsert_runtime_file_change(
                            &mut state,
                            RuntimeFileChange {
                                id: file_change_id.clone(),
                                tool: "codex-file-change".to_string(),
                                file_path: file_path.clone(),
                                summary: summary.clone(),
                                old_text: preview_file_text(workspace_root, &file_path),
                                new_text: None,
                                added_lines: None,
                                removed_lines: None,
                                status: "pending".to_string(),
                            },
                        );
                        upsert_runtime_event(
                            &mut state,
                            RuntimeChatEvent {
                                id: format!("file-{file_change_id}"),
                                kind: "file".to_string(),
                                title: file_path.clone(),
                                summary: Some(summary),
                                status: "pending".to_string(),
                                command_id: None,
                                file_change_id: Some(file_change_id),
                                text: None,
                                detail: None,
                                output: None,
                                tool_call_id: None,
                                parent_tool_call_id: None,
                                tool_name: None,
                                tool_kind: None,
                                source: None,
                            },
                        );
                        push_progress_event(&mut state, &format!("修改文件: {file_path}"));
                    }
                }
                _ => {
                    let _ = try_upsert_generic_tool_event(
                        &mut state,
                        &item,
                        "pending",
                        "codex-cli",
                        &[
                            "agent_message",
                            "reasoning",
                            "plan",
                            "command_execution",
                            "file_change",
                        ],
                    );
                }
            }
        }
        Some("item.completed") => {
            let item = parsed.get("item").cloned().unwrap_or(Value::Null);
            let mut state = state
                .lock()
                .map_err(|_| BackendCommandError::new("assistant state lock poisoned"))?;
            match item.get("type").and_then(Value::as_str) {
                Some("command_execution") => {
                    break_active_text_event(&mut state);
                    let command_id = item
                        .get("id")
                        .and_then(Value::as_str)
                        .map(ToString::to_string)
                        .unwrap_or_default();
                    let command = item
                        .get("command")
                        .and_then(Value::as_str)
                        .unwrap_or("命令");
                    let aggregated_output = item
                        .get("aggregated_output")
                        .and_then(Value::as_str)
                        .map(ToString::to_string);
                    let exit_code = item
                        .get("exit_code")
                        .and_then(Value::as_i64)
                        .map(|value| value as i32);
                    let status = if exit_code.unwrap_or(0) == 0 {
                        "completed"
                    } else {
                        "error"
                    };
                    upsert_runtime_command(
                        &mut state,
                        RuntimeTerminalCommand {
                            id: command_id.clone(),
                            command: command.to_string(),
                            description: Some("终端执行".to_string()),
                            stdout: aggregated_output,
                            stderr: None,
                            exit_code,
                            status: status.to_string(),
                        },
                    );
                    upsert_runtime_event(
                        &mut state,
                        RuntimeChatEvent {
                            id: format!("command-{command_id}"),
                            kind: "command".to_string(),
                            title: "终端执行".to_string(),
                            summary: Some(command.to_string()),
                            status: status.to_string(),
                            command_id: Some(command_id),
                            file_change_id: None,
                            text: None,
                            detail: None,
                            output: None,
                            tool_call_id: None,
                            parent_tool_call_id: None,
                            tool_name: None,
                            tool_kind: None,
                            source: None,
                        },
                    );
                }
                Some("file_change") => {
                    break_active_text_event(&mut state);
                    for (file_change_id, file_path, summary) in
                        extract_codex_file_change_entries(&item)
                    {
                        let old_text = state
                            .file_changes
                            .iter()
                            .find(|entry| entry.id == file_change_id)
                            .and_then(|entry| entry.old_text.clone());
                        let counts = get_runtime_file_change_counts(workspace_root, &file_path);
                        upsert_runtime_file_change(
                            &mut state,
                            RuntimeFileChange {
                                id: file_change_id.clone(),
                                tool: "codex-file-change".to_string(),
                                file_path: file_path.clone(),
                                summary: summary.clone(),
                                old_text,
                                new_text: preview_file_text(workspace_root, &file_path),
                                added_lines: counts.map(|(added_lines, _)| added_lines),
                                removed_lines: counts.map(|(_, removed_lines)| removed_lines),
                                status: "completed".to_string(),
                            },
                        );
                        upsert_runtime_event(
                            &mut state,
                            RuntimeChatEvent {
                                id: format!("file-{file_change_id}"),
                                kind: "file".to_string(),
                                title: file_path.clone(),
                                summary: Some(summary),
                                status: "completed".to_string(),
                                command_id: None,
                                file_change_id: Some(file_change_id),
                                text: None,
                                detail: None,
                                output: None,
                                tool_call_id: None,
                                parent_tool_call_id: None,
                                tool_name: None,
                                tool_kind: None,
                                source: None,
                            },
                        );
                    }
                }
                Some("agent_message") => {
                    if let Some(text) = item.get("text").and_then(Value::as_str) {
                        state.last_codex_message = text.to_string();
                        if !state.content.is_empty() {
                            state.content.push_str("\n\n");
                        }
                        state.content.push_str(text);
                        append_text_event(&mut state, text, true);
                    }
                }
                _ => {
                    let _ = try_upsert_generic_tool_event(
                        &mut state,
                        &item,
                        &status_from_tool_event_item(&item, "completed"),
                        "codex-cli",
                        &[
                            "agent_message",
                            "reasoning",
                            "plan",
                            "command_execution",
                            "file_change",
                        ],
                    );
                }
            }
        }
        Some("error") => {
            if let Some(message) = parsed.get("message").and_then(Value::as_str) {
                let mut state = state
                    .lock()
                    .map_err(|_| BackendCommandError::new("assistant state lock poisoned"))?;
                push_progress_event(&mut state, message);
            }
        }
        _ => {}
    }

    Ok(())
}

fn spawn_reader_thread(
    task_id: String,
    workspace_root: String,
    agent: String,
    reader: impl std::io::Read + Send + 'static,
    state: SharedRuntimeState,
    assistant_message_id: String,
    is_stderr: bool,
) {
    thread::spawn(move || {
        let mut reader = BufReader::new(reader);
        let mut buffer = String::new();
        let mut last_persist = Instant::now();
        loop {
            buffer.clear();
            match reader.read_line(&mut buffer) {
                Ok(0) => break,
                Ok(_) => {
                    if is_review_stop_requested(&task_id) {
                        continue;
                    }
                    let text = sanitize_output(&buffer);
                    if let Ok(mut snapshot) = state.lock() {
                        if is_stderr {
                            snapshot.raw_stderr.push_str(&text);
                            push_progress_event(&mut snapshot, text.trim());
                        } else {
                            snapshot.raw_stdout.push_str(&text);
                        }
                    }

                    if !is_stderr {
                        let trimmed = text.trim();
                        if !trimmed.is_empty() {
                            let _ = if agent == "claude-code" {
                                parse_claude_line(&task_id, &workspace_root, trimmed, &state)
                            } else if agent == "codex-cli" {
                                parse_codex_line(&task_id, &workspace_root, trimmed, &state)
                            } else {
                                let mut snapshot = state.lock().ok();
                                if let Some(ref mut snapshot) = snapshot {
                                    snapshot.content.push_str(&text);
                                }
                                Ok(())
                            };
                        }
                    } else if agent == "gemini-cli" {
                        if let Ok(mut snapshot) = state.lock() {
                            snapshot.content.push_str(&text);
                        }
                    }

                    if !is_review_stop_requested(&task_id)
                        && last_persist.elapsed().as_millis() >= PREVIEW_PERSIST_DEBOUNCE_MS as u128
                    {
                        let _ = persist_assistant_preview(&task_id, &assistant_message_id, &state);
                        last_persist = Instant::now();
                    }
                }
                Err(_) => break,
            }
        }
        if !is_review_stop_requested(&task_id) {
            let _ = persist_assistant_preview(&task_id, &assistant_message_id, &state);
        }
    });
}

fn finalize_app_server_task_run(
    task_id: &str,
    project_id: &str,
    workspace_root: &str,
    assistant_message_id: &str,
    state: &SharedRuntimeState,
    success: bool,
    interrupted: bool,
) {
    let snapshot = match state.lock() {
        Ok(mut state) => {
            let final_status = if success { "completed" } else { "error" }.to_string();
            let mut completed_commands = Vec::new();
            for command in &mut state.commands {
                if command.status == "pending" {
                    command.status = final_status.clone();
                    completed_commands.push(command.clone());
                }
            }
            let mut completed_file_changes = Vec::new();
            for file_change in &mut state.file_changes {
                if file_change.status == "pending" {
                    file_change.status = final_status.clone();
                    completed_file_changes.push(file_change.clone());
                }
            }
            let mut completed_events = Vec::new();
            for event in &mut state.events {
                if event.status == "pending" {
                    event.status = final_status.clone();
                    completed_events.push(event.clone());
                }
            }
            for command in completed_commands {
                emit_runtime_stream_event(
                    &mut state,
                    RuntimeStreamEventData::CommandResult { command },
                );
            }
            for file_change in completed_file_changes {
                emit_runtime_stream_event(
                    &mut state,
                    RuntimeStreamEventData::FileResult { file_change },
                );
            }
            for event in completed_events {
                emit_runtime_stream_event(&mut state, RuntimeStreamEventData::Timeline { event });
            }

            let final_text = if interrupted {
                interrupted_preview_content(&state)
            } else if !state.content.trim().is_empty() {
                state.content.trim().to_string()
            } else if !state.last_codex_message.trim().is_empty() {
                state.last_codex_message.trim().to_string()
            } else if !state.raw_stderr.trim().is_empty() {
                state.raw_stderr.trim().to_string()
            } else {
                "任务执行完成。".to_string()
            };
            let output =
                if !state.raw_stdout.trim().is_empty() || !state.raw_stderr.trim().is_empty() {
                    format!(
                        "{}{}",
                        state.raw_stdout,
                        if state.raw_stderr.is_empty() {
                            String::new()
                        } else {
                            format!("\n{}", state.raw_stderr)
                        }
                    )
                } else {
                    final_text.clone()
                };

            let completion_reason = if interrupted {
                "interrupted"
            } else if success {
                "completed"
            } else {
                "error"
            };
            upsert_runtime_completion_event(&mut state, "codex-cli", completion_reason, &final_status);

            (
                final_text.if_empty_then(if success {
                    "任务执行完成。"
                } else {
                    "任务执行失败。"
                }),
                output,
                build_message_meta(&state, None, interrupted),
            )
        }
        Err(_) => (
            "任务执行结束，但状态解析失败。".to_string(),
            String::new(),
            None,
        ),
    };

    let completed_at = now_iso();
    if let Ok(conn) = open_db() {
        let _ = conn.execute(
            "UPDATE messages SET content = ?, meta = ?, created_at = ? WHERE id = ?",
            params![snapshot.0, snapshot.2, completed_at, assistant_message_id],
        );
        let _ = conn.execute(
            "UPDATE tasks SET status = 'reviewing', completed_at = ?, output = ? WHERE id = ?",
            params![completed_at, snapshot.1, task_id],
        );
        let _ = auto_stage_and_commit_task_changes(&conn, task_id, workspace_root);
        let _ = conn.execute(
            "UPDATE projects SET updated_at = ? WHERE id = ?",
            params![now_iso(), project_id],
        );
    }

    if let Ok(mut state) = state.lock() {
        emit_runtime_stream_event(&mut state, RuntimeStreamEventData::Done { interrupted });
    }
}

fn start_codex_app_server_run(
    app_handle: AppHandle,
    task_id: String,
    project_id: String,
    workspace_root: String,
    prompt: String,
    applied_skills: Vec<AppliedSkillInfo>,
    model: String,
    permission_mode: String,
    user_message_content: String,
    user_message_meta: Option<String>,
) -> CommandResult<()> {
    let conn = open_db()?;
    let reusable_session =
        get_reusable_agent_session(&conn, &task_id, "codex-cli", &workspace_root)?;
    let interrupted_context = if reusable_session.is_none() {
        get_latest_interrupted_assistant_message(&conn, &task_id)?
    } else {
        String::new()
    };
    let final_prompt = if interrupted_context.trim().is_empty() {
        prompt
    } else {
        build_interrupted_continuation_message(&interrupted_context, &prompt)
    };
    let now = now_iso();
    update_task_running_state(&conn, &task_id, &now)?;
    conn.execute(
        "INSERT INTO messages (id, task_id, role, content, meta, created_at) VALUES (?, ?, 'user', ?, ?, ?)",
        params![Uuid::new_v4().to_string(), task_id, user_message_content, user_message_meta, now],
    )?;
    let assistant_message_id = Uuid::new_v4().to_string();
    conn.execute(
        "INSERT INTO messages (id, task_id, role, content, created_at) VALUES (?, ?, 'assistant', ?, ?)",
        params![
            assistant_message_id,
            task_id,
            "正在执行任务...",
            now_iso()
        ],
    )?;
    drop(conn);

    let resolved_cmd = resolve_command_path("codex");
    let mut command = Command::new(&resolved_cmd);
    command
        .args(["app-server", "--listen", "stdio://"])
        .current_dir(&workspace_root)
        .envs(std::env::vars())
        .env("PATH", merged_path_env())
        .env("FORCE_COLOR", "0")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(unix)]
    command.process_group(0);

    let mut child = command.spawn().map_err(|error| {
        if resolved_cmd == "codex" {
            BackendCommandError::new(format!("无法启动 codex app-server: {}", error))
        } else {
            BackendCommandError::new(format!(
                "无法启动 codex app-server ({resolved_cmd}): {}",
                error
            ))
        }
    })?;
    let stdin = child
        .stdin
        .take()
        .ok_or_else(|| BackendCommandError::new("无法打开 Codex app-server stdin"))?;
    let stdin = Arc::new(Mutex::new(stdin));
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| BackendCommandError::new("无法打开 Codex app-server stdout"))?;
    let stderr = child.stderr.take();
    let shared_child = Arc::new(Mutex::new(child));
    register_task_process(&task_id, shared_child.clone());

    let state = Arc::new(Mutex::new(AssistantRuntimeState::new(
        task_id.clone(),
        assistant_message_id.clone(),
        app_handle,
    )));
    register_active_codex_app_server_control(&task_id, stdin.clone(), state.clone());
    if let Ok(mut snapshot) = state.lock() {
        emit_applied_skill_events(&mut snapshot, &applied_skills);
    }

    if let Some(stderr) = stderr {
        let state_for_stderr = state.clone();
        let task_for_stderr = task_id.clone();
        thread::spawn(move || {
            let mut reader = BufReader::new(stderr);
            let mut buffer = String::new();
            loop {
                buffer.clear();
                match reader.read_line(&mut buffer) {
                    Ok(0) => break,
                    Ok(_) => {
                        if is_review_stop_requested(&task_for_stderr) {
                            continue;
                        }
                        let text = sanitize_output(&buffer);
                        let trimmed = text.trim();
                        if let Ok(mut snapshot) = state_for_stderr.lock() {
                            snapshot.raw_stderr.push_str(&text);
                            if !trimmed.is_empty() {
                                push_progress_event(&mut snapshot, trimmed);
                            }
                        }
                    }
                    Err(_) => break,
                }
            }
        });
    }

    thread::spawn(move || {
        let mut reader = BufReader::new(stdout);
        let mut line = String::new();
        let mut request_id = 0_u64;
        let approval_policy = codex_app_server_approval_policy(&permission_mode).to_string();
        let sandbox_mode = codex_app_server_sandbox_mode(&permission_mode).to_string();
        let mut turn_completed_successfully = false;
        let result: CommandResult<()> = (|| {
            request_id += 1;
            {
                let mut stdin = stdin
                    .lock()
                    .map_err(|_| BackendCommandError::new("codex app-server stdin lock poisoned"))?;
                send_codex_app_server_request(
                    &mut *stdin,
                    request_id,
                    "initialize",
                    json!({
                        "clientInfo": { "name": "repoverge", "version": env!("CARGO_PKG_VERSION") },
                        "capabilities": Value::Null,
                    }),
                )?;
            }

            let mut active_thread_id = reusable_session.clone().unwrap_or_default();
            let mut thread_ready = false;
            let mut last_persist = Instant::now();

            while !thread_ready {
                line.clear();
                if reader.read_line(&mut line)? == 0 {
                    return Err(BackendCommandError::new(
                        "Codex app-server 在初始化阶段提前退出",
                    ));
                }
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let message: Value = match serde_json::from_str(trimmed) {
                    Ok(value) => value,
                    Err(_) => continue,
                };

                if message.get("id").and_then(Value::as_u64) == Some(request_id) {
                    if message.get("result").is_some() {
                        break;
                    }
                    return Err(BackendCommandError::new(app_server_error_message(&message)));
                }
            }

            request_id += 1;
            if reusable_session.is_some() {
                let mut stdin = stdin
                    .lock()
                    .map_err(|_| BackendCommandError::new("codex app-server stdin lock poisoned"))?;
                send_codex_app_server_request(
                    &mut *stdin,
                    request_id,
                    "thread/resume",
                    json!({
                        "threadId": reusable_session,
                        "persistExtendedHistory": false,
                        "cwd": workspace_root,
                        "approvalPolicy": approval_policy,
                        "sandbox": sandbox_mode,
                        "model": model,
                    }),
                )?;
            } else {
                let mut stdin = stdin
                    .lock()
                    .map_err(|_| BackendCommandError::new("codex app-server stdin lock poisoned"))?;
                send_codex_app_server_request(
                    &mut *stdin,
                    request_id,
                    "thread/start",
                    json!({
                        "cwd": workspace_root,
                        "approvalPolicy": approval_policy,
                        "sandbox": sandbox_mode,
                        "model": model,
                    }),
                )?;
            }

            let mut need_fresh_thread = false;
            while !thread_ready {
                line.clear();
                if reader.read_line(&mut line)? == 0 {
                    return Err(BackendCommandError::new(
                        "Codex app-server 在线程启动阶段提前退出",
                    ));
                }
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let message: Value = match serde_json::from_str(trimmed) {
                    Ok(value) => value,
                    Err(_) => continue,
                };

                if try_handle_codex_app_server_request(&message, &state)? {
                    if last_persist.elapsed().as_millis() >= PREVIEW_PERSIST_DEBOUNCE_MS as u128 {
                        let assistant_message_id = {
                            state
                                .lock()
                                .map(|snapshot| snapshot.assistant_message_id.clone())
                                .unwrap_or_default()
                        };
                        if !assistant_message_id.is_empty() {
                            let _ = persist_assistant_preview(
                                &task_id,
                                &assistant_message_id,
                                &state,
                            );
                        }
                        last_persist = Instant::now();
                    }
                    continue;
                }

                if message.get("id").and_then(Value::as_u64) == Some(request_id) {
                    if let Some(result) = message.get("result") {
                        active_thread_id = result
                            .get("thread")
                            .and_then(|thread| thread.get("id"))
                            .and_then(Value::as_str)
                            .unwrap_or_default()
                            .to_string();
                        thread_ready = !active_thread_id.is_empty();
                    } else {
                        need_fresh_thread = reusable_session.is_some();
                        break;
                    }
                    continue;
                }

                if handle_codex_app_server_notification(&workspace_root, &message, &state)?
                    .is_some()
                {
                    turn_completed_successfully = true;
                }
                if last_persist.elapsed().as_millis() >= PREVIEW_PERSIST_DEBOUNCE_MS as u128 {
                    let _ = persist_assistant_preview(&task_id, &assistant_message_id, &state);
                    last_persist = Instant::now();
                }
            }

            if need_fresh_thread {
                request_id += 1;
                let mut stdin = stdin
                    .lock()
                    .map_err(|_| BackendCommandError::new("codex app-server stdin lock poisoned"))?;
                send_codex_app_server_request(
                    &mut *stdin,
                    request_id,
                    "thread/start",
                    json!({
                        "cwd": workspace_root,
                        "approvalPolicy": approval_policy,
                        "sandbox": sandbox_mode,
                        "model": model,
                    }),
                )?;

                while !thread_ready {
                    line.clear();
                    if reader.read_line(&mut line)? == 0 {
                        return Err(BackendCommandError::new(
                            "Codex app-server 在线程重建阶段提前退出",
                        ));
                    }
                    let trimmed = line.trim();
                    if trimmed.is_empty() {
                        continue;
                    }
                    let message: Value = match serde_json::from_str(trimmed) {
                        Ok(value) => value,
                        Err(_) => continue,
                    };

                    if try_handle_codex_app_server_request(&message, &state)? {
                        if last_persist.elapsed().as_millis() >= PREVIEW_PERSIST_DEBOUNCE_MS as u128 {
                            let assistant_message_id = {
                                state
                                    .lock()
                                    .map(|snapshot| snapshot.assistant_message_id.clone())
                                    .unwrap_or_default()
                            };
                            if !assistant_message_id.is_empty() {
                                let _ = persist_assistant_preview(
                                    &task_id,
                                    &assistant_message_id,
                                    &state,
                                );
                            }
                            last_persist = Instant::now();
                        }
                        continue;
                    }

                    if message.get("id").and_then(Value::as_u64) == Some(request_id) {
                        if let Some(result) = message.get("result") {
                            active_thread_id = result
                                .get("thread")
                                .and_then(|thread| thread.get("id"))
                                .and_then(Value::as_str)
                                .unwrap_or_default()
                                .to_string();
                            break;
                        }
                        return Err(BackendCommandError::new(app_server_error_message(&message)));
                    }

                    if handle_codex_app_server_notification(&workspace_root, &message, &state)?
                        .is_some()
                    {
                        turn_completed_successfully = true;
                    }
                    if last_persist.elapsed().as_millis() >= PREVIEW_PERSIST_DEBOUNCE_MS as u128 {
                        let _ = persist_assistant_preview(&task_id, &assistant_message_id, &state);
                        last_persist = Instant::now();
                    }
                }
            }

            if active_thread_id.is_empty() {
                return Err(BackendCommandError::new("Codex app-server 未返回 threadId"));
            }

            if let Ok(conn) = open_db() {
                let _ = upsert_agent_session(
                    &conn,
                    &task_id,
                    "codex-cli",
                    &active_thread_id,
                    Some(&workspace_root),
                );
            }

            request_id += 1;
            {
                let mut stdin = stdin
                    .lock()
                    .map_err(|_| BackendCommandError::new("codex app-server stdin lock poisoned"))?;
                send_codex_app_server_request(
                    &mut *stdin,
                    request_id,
                    "turn/start",
                    json!({
                        "threadId": active_thread_id,
                        "cwd": workspace_root,
                        "model": model,
                        "approvalPolicy": approval_policy,
                        "input": [
                            {
                                "type": "text",
                                "text": final_prompt,
                                "text_elements": [],
                            }
                        ],
                    }),
                )?;
            }

            let mut turn_started = false;
            while !turn_completed_successfully {
                line.clear();
                if reader.read_line(&mut line)? == 0 {
                    return Err(BackendCommandError::new(
                        "Codex app-server 在回复完成前提前退出",
                    ));
                }
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let message: Value = match serde_json::from_str(trimmed) {
                    Ok(value) => value,
                    Err(_) => continue,
                };

                if try_handle_codex_app_server_request(&message, &state)? {
                    if last_persist.elapsed().as_millis() >= PREVIEW_PERSIST_DEBOUNCE_MS as u128 {
                        let assistant_message_id = {
                            state
                                .lock()
                                .map(|snapshot| snapshot.assistant_message_id.clone())
                                .unwrap_or_default()
                        };
                        if !assistant_message_id.is_empty() {
                            let _ = persist_assistant_preview(
                                &task_id,
                                &assistant_message_id,
                                &state,
                            );
                        }
                        last_persist = Instant::now();
                    }
                    continue;
                }

                if message.get("id").and_then(Value::as_u64) == Some(request_id) {
                    if message.get("result").is_some() {
                        turn_started = true;
                        continue;
                    }
                    return Err(BackendCommandError::new(app_server_error_message(&message)));
                }

                if let Some(success) =
                    handle_codex_app_server_notification(&workspace_root, &message, &state)?
                {
                    turn_completed_successfully = success;
                    continue;
                }

                if last_persist.elapsed().as_millis() >= PREVIEW_PERSIST_DEBOUNCE_MS as u128 {
                    let _ = persist_assistant_preview(&task_id, &assistant_message_id, &state);
                    last_persist = Instant::now();
                }
            }

            if !turn_started {
                return Err(BackendCommandError::new(
                    "Codex app-server 未确认 turn/start",
                ));
            }

            Ok(())
        })();

        let interrupted = consume_review_stop(&task_id);
        unregister_active_codex_app_server_control(&task_id);
        if let Ok(mut proc) = shared_child.lock() {
            let _ = proc.kill();
        }
        unregister_task_process(&task_id);

        if let Err(error) = &result {
            if let Ok(mut snapshot) = state.lock() {
                push_progress_event(&mut snapshot, &error.message);
                if snapshot.content.trim().is_empty() {
                    snapshot.content = format!("错误: {}", error.message);
                }
            }
        }

        let success = result.is_ok() && !interrupted && turn_completed_successfully;
        finalize_app_server_task_run(
            &task_id,
            &project_id,
            &workspace_root,
            &assistant_message_id,
            &state,
            success,
            interrupted,
        );
    });

    Ok(())
}

fn start_agent_run(
    app_handle: AppHandle,
    task_id: String,
    project_id: String,
    workspace_root: String,
    prompt: String,
    applied_skills: Vec<AppliedSkillInfo>,
    agent_type: String,
    model: String,
    permission_mode: String,
    use_plan: bool,
    user_message_content: String,
    user_message_meta: Option<String>,
) -> CommandResult<()> {
    if agent_type == "codex-cli" {
        return start_codex_app_server_run(
            app_handle,
            task_id,
            project_id,
            workspace_root,
            prompt,
            applied_skills,
            model,
            permission_mode,
            user_message_content,
            user_message_meta,
        );
    }

    let conn = open_db()?;
    let reusable_session =
        get_reusable_agent_session(&conn, &task_id, &agent_type, &workspace_root)?;
    let interrupted_context = if reusable_session.is_none() {
        get_latest_interrupted_assistant_message(&conn, &task_id)?
    } else {
        String::new()
    };
    let claude_pending_session = if agent_type == "claude-code" && reusable_session.is_none() {
        let session_id = Uuid::new_v4().to_string();
        upsert_agent_session(
            &conn,
            &task_id,
            &agent_type,
            &session_id,
            Some(&workspace_root),
        )?;
        Some(session_id)
    } else {
        None
    };
    let final_prompt = if interrupted_context.trim().is_empty() {
        prompt
    } else {
        build_interrupted_continuation_message(&interrupted_context, &prompt)
    };
    let now = now_iso();
    update_task_running_state(&conn, &task_id, &now)?;
    conn.execute(
        "INSERT INTO messages (id, task_id, role, content, meta, created_at) VALUES (?, ?, 'user', ?, ?, ?)",
        params![Uuid::new_v4().to_string(), task_id, user_message_content, user_message_meta, now],
    )?;
    let assistant_message_id = Uuid::new_v4().to_string();
    conn.execute(
        "INSERT INTO messages (id, task_id, role, content, created_at) VALUES (?, ?, 'assistant', ?, ?)",
        params![
            assistant_message_id,
            task_id,
            "正在执行任务...",
            now_iso()
        ],
    )?;
    drop(conn);

    let (cmd, args) = match agent_type.as_str() {
        "codex-cli" => resolve_codex_launch(
            &final_prompt,
            &permission_mode,
            &model,
            reusable_session.as_deref(),
        ),
        "gemini-cli" => (
            "gemini".to_string(),
            build_gemini_args(
                &final_prompt,
                &model,
                &permission_mode,
                reusable_session.as_deref(),
            ),
        ),
        _ => (
            "claude".to_string(),
            build_claude_args(
                &final_prompt,
                &model,
                &permission_mode,
                use_plan,
                reusable_session
                    .as_deref()
                    .or(claude_pending_session.as_deref()),
            ),
        ),
    };
    let resolved_cmd = if agent_type == "codex-cli" {
        cmd.clone()
    } else {
        resolve_command_path(&cmd)
    };

    let mut command = Command::new(&resolved_cmd);
    command
        .args(args.iter())
        .current_dir(&workspace_root)
        .envs(std::env::vars())
        .env("PATH", merged_path_env())
        .env("FORCE_COLOR", "0")
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(unix)]
    command.process_group(0);

    let mut child = command.spawn().map_err(|error| {
        if resolved_cmd == cmd {
            BackendCommandError::new(format!("无法启动 {cmd}: {}", error))
        } else {
            BackendCommandError::new(format!("无法启动 {cmd} ({resolved_cmd}): {}", error))
        }
    })?;
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let shared_child = Arc::new(Mutex::new(child));
    register_task_process(&task_id, shared_child.clone());

    let state = Arc::new(Mutex::new(AssistantRuntimeState::new(
        task_id.clone(),
        assistant_message_id.clone(),
        app_handle,
    )));
    if let Ok(mut snapshot) = state.lock() {
        emit_applied_skill_events(&mut snapshot, &applied_skills);
    }
    if let Some(stdout) = stdout {
        spawn_reader_thread(
            task_id.clone(),
            workspace_root.clone(),
            agent_type.clone(),
            stdout,
            state.clone(),
            assistant_message_id.clone(),
            false,
        );
    }
    if let Some(stderr) = stderr {
        spawn_reader_thread(
            task_id.clone(),
            workspace_root.clone(),
            agent_type.clone(),
            stderr,
            state.clone(),
            assistant_message_id.clone(),
            true,
        );
    }

    thread::spawn(move || {
        let exit_code = wait_for_child_exit(&shared_child)
            .unwrap_or(Some(1))
            .unwrap_or(1);
        unregister_task_process(&task_id);
        thread::sleep(Duration::from_millis(PREVIEW_PERSIST_DEBOUNCE_MS));

        let snapshot = match state.lock() {
            Ok(mut state) => {
                let interrupted = consume_review_stop(&task_id);
                let final_status = if exit_code == 0 { "completed" } else { "error" }.to_string();
                let mut completed_commands = Vec::new();
                for command in &mut state.commands {
                    if command.status == "pending" {
                        command.status = final_status.clone();
                        completed_commands.push(command.clone());
                    }
                }
                let mut completed_file_changes = Vec::new();
                for file_change in &mut state.file_changes {
                    if file_change.status == "pending" {
                        file_change.status = final_status.clone();
                        completed_file_changes.push(file_change.clone());
                    }
                }
                let mut completed_events = Vec::new();
                for event in &mut state.events {
                    if event.status == "pending" {
                        event.status = final_status.clone();
                        completed_events.push(event.clone());
                    }
                }
                for command in completed_commands {
                    emit_runtime_stream_event(
                        &mut state,
                        RuntimeStreamEventData::CommandResult { command },
                    );
                }
                for file_change in completed_file_changes {
                    emit_runtime_stream_event(
                        &mut state,
                        RuntimeStreamEventData::FileResult { file_change },
                    );
                }
                for event in completed_events {
                    emit_runtime_stream_event(
                        &mut state,
                        RuntimeStreamEventData::Timeline { event },
                    );
                }
                let final_text = if interrupted {
                    interrupted_preview_content(&state)
                } else {
                    if !state.content.trim().is_empty() {
                        state.content.trim().to_string()
                    } else if !state.last_codex_message.trim().is_empty() {
                        state.last_codex_message.trim().to_string()
                    } else if !state.raw_stderr.trim().is_empty() {
                        state.raw_stderr.trim().to_string()
                    } else if agent_type == "codex-cli" {
                        sanitize_codex_fallback_text(&state.raw_stdout)
                    } else {
                        state.raw_stdout.trim().to_string()
                    }
                };
                let output = format!(
                    "{}{}",
                    state.raw_stdout,
                    if state.raw_stderr.is_empty() {
                        String::new()
                    } else {
                        format!("\n{}", state.raw_stderr)
                    }
                );
                let completion_reason = if interrupted {
                    "interrupted"
                } else if exit_code == 0 {
                    "completed"
                } else {
                    "error"
                };
                upsert_runtime_completion_event(
                    &mut state,
                    &agent_type,
                    completion_reason,
                    &final_status,
                );
                (
                    final_text.if_empty_then(if exit_code == 0 {
                        "任务执行完成。"
                    } else {
                        "任务执行失败。"
                    }),
                    output,
                    build_message_meta(&state, None, interrupted),
                    interrupted,
                )
            }
            Err(_) => (
                "任务执行结束，但状态解析失败。".to_string(),
                String::new(),
                None,
                false,
            ),
        };

        let completed_at = now_iso();
        if let Ok(conn) = open_db() {
            let _ = conn.execute(
                "UPDATE messages SET content = ?, meta = ?, created_at = ? WHERE id = ?",
                params![snapshot.0, snapshot.2, completed_at, assistant_message_id],
            );
            let _ = conn.execute(
                "UPDATE tasks SET status = 'reviewing', completed_at = ?, output = ? WHERE id = ?",
                params![completed_at, snapshot.1, task_id],
            );

            if agent_type == "gemini-cli" && exit_code == 0 && reusable_session.is_none() {
                let _ = upsert_agent_session(
                    &conn,
                    &task_id,
                    "gemini-cli",
                    GEMINI_LATEST_SESSION_ID,
                    Some(&workspace_root),
                );
            }

            let _ =
                auto_stage_and_commit_task_changes(&conn, &task_id, &workspace_root);
            let _ = conn.execute(
                "UPDATE projects SET updated_at = ? WHERE id = ?",
                params![now_iso(), project_id],
            );
        }

        if let Ok(mut state) = state.lock() {
            emit_runtime_stream_event(
                &mut state,
                RuntimeStreamEventData::Done {
                    interrupted: snapshot.3,
                },
            );
        }
    });

    Ok(())
}

#[tauri::command]
pub fn copy_text_to_clipboard(text: String) -> CommandResult<HashMap<String, bool>> {
    copy_text_to_system_clipboard(&text)?;
    Ok(HashMap::from([(String::from("ok"), true)]))
}

#[tauri::command]
pub fn get_git_settings() -> CommandResult<SettingsPayload> {
    let conn = open_db()?;
    Ok(SettingsPayload {
        git: read_git_settings(&conn)?,
    })
}

#[tauri::command]
pub fn update_git_settings(git: Value) -> CommandResult<SettingsPayload> {
    let conn = open_db()?;
    Ok(SettingsPayload {
        git: save_git_settings(&conn, Some(git))?,
    })
}

#[tauri::command]
pub fn apply_git_ignore_settings(directory: String) -> CommandResult<Value> {
    let trimmed = directory.trim();
    if trimmed.is_empty() {
        return Err(BackendCommandError::new("目录不能为空"));
    }

    let conn = open_db()?;
    let settings = read_git_settings(&conn)?;
    let exclude_path = sync_git_ignore_settings_for_directory(trimmed, &settings)?;

    Ok(json!({
        "applied": exclude_path.is_some(),
        "exclude_path": exclude_path.map(|path| path.to_string_lossy().to_string()),
    }))
}

#[tauri::command]
pub fn list_projects() -> CommandResult<Vec<ProjectListItem>> {
    let conn = open_db()?;
    let mut stmt = conn.prepare(
        "
        SELECT
          p.*,
          COALESCE(stats.task_count, 0) AS task_count,
          COALESCE(stats.running_count, 0) AS running_count,
          COALESCE(stats.completed_count, 0) AS completed_count,
          COALESCE(stats.failed_count, 0) AS failed_count
        FROM projects p
        LEFT JOIN (
          SELECT
            project_id,
            COUNT(*) AS task_count,
            SUM(CASE WHEN status IN ('running', 'queued') THEN 1 ELSE 0 END) AS running_count,
            SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed_count,
            SUM(CASE WHEN status = 'reviewing' THEN 1 ELSE 0 END) AS failed_count
          FROM tasks
          GROUP BY project_id
        ) AS stats ON stats.project_id = p.id
        ORDER BY p.created_at DESC, p.id DESC
        ",
    )?;
    let rows = stmt.query_map([], |row| {
        Ok(ProjectListItem {
            project: row_to_project(row)?,
            task_count: row.get("task_count")?,
            running_count: row.get("running_count")?,
            completed_count: row.get("completed_count")?,
            failed_count: row.get("failed_count")?,
        })
    })?;
    let mut items = Vec::new();
    for row in rows {
        items.push(row?);
    }
    Ok(items)
}

#[tauri::command]
pub fn create_project(data: CreateProjectInput) -> CommandResult<Project> {
    ensure_directory_exists(&data.directory)?;
    if data.initialize_git.unwrap_or(false) {
        initialize_git_repo_with_initial_commit(&data.directory)?;
    } else {
        ensure_git_repository(&data.directory)?;
    }

    let conn = open_db()?;
    let id = Uuid::new_v4().to_string();
    let now = now_iso();
    conn.execute(
        "
        INSERT INTO projects (
          id, name, description, directory, default_agent, preferred_editor, custom_editor, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ",
        params![
            id,
            data.name,
            data.description,
            data.directory,
            if data.default_agent.trim().is_empty() { "claude-code" } else { &data.default_agent },
            if data.preferred_editor.trim().is_empty() { "vscode" } else { &data.preferred_editor },
            data.custom_editor,
            now,
            now
        ],
    )?;
    get_project_by_id(&conn, &id)
}

#[tauri::command]
pub fn update_project(project_id: String, data: CreateProjectInput) -> CommandResult<Project> {
    let conn = open_db()?;
    get_project_by_id(&conn, &project_id)?;
    conn.execute(
        "
        UPDATE projects
        SET name = ?, description = ?, directory = ?, default_agent = ?, preferred_editor = ?, custom_editor = ?, updated_at = ?
        WHERE id = ?
        ",
        params![
            data.name,
            data.description,
            data.directory,
            if data.default_agent.trim().is_empty() { "claude-code" } else { &data.default_agent },
            if data.preferred_editor.trim().is_empty() { "vscode" } else { &data.preferred_editor },
            data.custom_editor,
            now_iso(),
            project_id
        ],
    )?;
    get_project_by_id(&conn, &project_id)
}

#[tauri::command]
pub fn delete_project(project_id: String) -> CommandResult<HashMap<String, bool>> {
    let conn = open_db()?;
    conn.execute(
        "DELETE FROM tasks WHERE project_id = ?",
        [project_id.clone()],
    )?;
    conn.execute("DELETE FROM projects WHERE id = ?", [project_id])?;
    Ok(HashMap::from([(String::from("ok"), true)]))
}

#[tauri::command]
pub fn list_tasks(project_id: String) -> CommandResult<Vec<Task>> {
    let conn = open_db()?;
    let mut stmt = conn.prepare(&format!(
        "{} WHERE project_id = ? ORDER BY created_at DESC",
        task_select_sql()
    ))?;
    let rows = stmt.query_map([project_id], row_to_task)?;
    let mut items = Vec::new();
    for row in rows {
        items.push(row?);
    }
    Ok(items)
}

#[tauri::command]
pub fn get_task(task_id: String) -> CommandResult<Task> {
    let conn = open_db()?;
    get_task_by_id(&conn, &task_id)
}

#[tauri::command]
pub fn create_task(data: CreateTaskInput) -> CommandResult<Task> {
    let conn = open_db()?;
    if data.project_id.trim().is_empty()
        || data.title.trim().is_empty()
        || data.prompt.trim().is_empty()
    {
        return Err(BackendCommandError::new("项目ID、标题和提示词为必填项"));
    }
    let project = get_project_by_id(&conn, &data.project_id)?;
    let settings = read_git_settings(&conn)?;

    if !repo_has_head_commit(&project.directory) {
        if data.auto_initialize_repo.unwrap_or(false) {
            initialize_git_repo_with_initial_commit(&project.directory)?;
        } else {
            return Err(BackendCommandError::with_code(
                "当前仓库还没有任何提交，无法创建任务工作树。请先提交一次初始版本后再试。",
                "missing_head",
            ));
        }
    }

    let id = Uuid::new_v4().to_string();
    let (permission, model) = get_agent_defaults(data.agent_type.as_deref());
    let (worktree_branch, worktree_path) = if data.use_worktree.unwrap_or(true) {
        let (branch, path) = create_task_worktree(
            &project.directory,
            &data.title,
            &id,
            data.base_branch.as_deref(),
            &settings,
        )?;
        (Some(branch), Some(path))
    } else {
        (None, None)
    };

    let now = now_iso();
    conn.execute(
        "
        INSERT INTO tasks (
          id, project_id, title, prompt, agent_type, status, execution_mode, permission_mode, model,
          use_plan, use_worktree, attachments, output, target_branch, worktree_branch, worktree_path, created_at
        ) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?)
        ",
        params![
            id,
            data.project_id,
            data.title,
            data.prompt,
            data.agent_type.unwrap_or_else(|| "claude-code".to_string()),
            data.execution_mode.unwrap_or_else(|| "sequential".to_string()),
            data.permission_mode.unwrap_or_else(|| permission.to_string()),
            data.model.unwrap_or_else(|| model.to_string()),
            if data.use_plan.unwrap_or(false) { 1 } else { 0 },
            if data.use_worktree.unwrap_or(true) { 1 } else { 0 },
            serde_json::to_string(&data.attachments.unwrap_or_default()).unwrap_or_else(|_| "[]".to_string()),
            data.target_branch.or(data.base_branch),
            worktree_branch,
            worktree_path,
            now,
        ],
    )?;
    get_task_by_id(&conn, &id)
}

#[tauri::command]
pub fn update_task(task_id: String, data: UpdateTaskInput) -> CommandResult<Task> {
    let conn = open_db()?;
    let existing = get_task_by_id(&conn, &task_id)?;

    if data.action.as_deref() == Some("stop-review") {
        let _ = request_task_review_stop(&task_id);
        conn.execute(
            "UPDATE tasks SET status = 'reviewing' WHERE id = ?",
            [task_id.clone()],
        )?;
        return get_task_by_id(&conn, &task_id);
    }

    if let Some(status) = data.status.as_deref() {
        if matches!(
            status,
            "pending" | "queued" | "reviewing" | "completed" | "cancelled"
        ) {
            if status == "cancelled" {
                let _ = request_task_review_stop(&task_id);
            }
            conn.execute(
                "UPDATE tasks SET status = ? WHERE id = ?",
                params![status, task_id.clone()],
            )?;
            return get_task_by_id(&conn, &task_id);
        }
    }

    let project = get_project_by_id(&conn, &existing.project_id)?;
    let settings = read_git_settings(&conn)?;
    let next_use_worktree = data.use_worktree.unwrap_or(existing.use_worktree);
    let next_agent_type = data
        .agent_type
        .clone()
        .unwrap_or_else(|| existing.agent_type.clone());
    let (default_permission, default_model) = get_agent_defaults(Some(&next_agent_type));
    let mut worktree_branch = existing.worktree_branch.clone();
    let mut worktree_path = existing.worktree_path.clone();

    if next_use_worktree && worktree_path.is_none() {
        let (branch, path) = create_task_worktree(
            &project.directory,
            data.title.as_deref().unwrap_or(&existing.title),
            &task_id,
            data.base_branch.as_deref(),
            &settings,
        )?;
        worktree_branch = Some(branch);
        worktree_path = Some(path);
    }

    if !next_use_worktree && worktree_path.is_some() {
        remove_task_worktree(
            &project.directory,
            worktree_path.as_deref(),
            worktree_branch.as_deref(),
            &settings,
        );
        worktree_branch = None;
        worktree_path = None;
    }

    conn.execute(
        "
        UPDATE tasks
        SET title = ?, prompt = ?, agent_type = ?, execution_mode = ?, permission_mode = ?, model = ?,
            use_plan = ?, use_worktree = ?, target_branch = ?, worktree_branch = ?, worktree_path = ?
        WHERE id = ?
        ",
        params![
            data.title.unwrap_or(existing.title),
            data.prompt.unwrap_or(existing.prompt),
            next_agent_type,
            data.execution_mode.unwrap_or(existing.execution_mode),
            data.permission_mode.unwrap_or_else(|| {
                if existing.permission_mode.trim().is_empty() {
                    default_permission.to_string()
                } else {
                    existing.permission_mode.clone()
                }
            }),
            data.model.unwrap_or_else(|| {
                if existing.model.trim().is_empty() {
                    default_model.to_string()
                } else {
                    existing.model.clone()
                }
            }),
            if data.use_plan.unwrap_or(existing.use_plan) { 1 } else { 0 },
            if next_use_worktree { 1 } else { 0 },
            data.target_branch.or(data.base_branch).or(existing.target_branch),
            worktree_branch,
            worktree_path,
            task_id.clone(),
        ],
    )?;

    get_task_by_id(&conn, &task_id)
}

#[tauri::command]
pub fn delete_task(task_id: String) -> CommandResult<HashMap<String, bool>> {
    let conn = open_db()?;
    let task = get_task_by_id(&conn, &task_id)?;
    let project = get_project_by_id(&conn, &task.project_id)?;
    let settings = read_git_settings(&conn)?;
    let _ = request_task_review_stop(&task_id);

    let project_id = task.project_id.clone();
    let project_directory = project.directory.clone();
    let worktree_path = task.worktree_path.clone();
    let worktree_branch = task.worktree_branch.clone();

    conn.execute("DELETE FROM tasks WHERE id = ?", [task_id])?;
    let _ = conn.execute(
        "UPDATE projects SET updated_at = ? WHERE id = ?",
        params![now_iso(), project_id.clone()],
    );

    thread::spawn(move || {
        remove_task_worktree(
            &project_directory,
            worktree_path.as_deref(),
            worktree_branch.as_deref(),
            &settings,
        );

        if let Ok(conn) = open_db() {
            let _ = conn.execute(
                "UPDATE projects SET updated_at = ? WHERE id = ?",
                params![now_iso(), project_id],
            );
        }
    });

    Ok(HashMap::from([(String::from("ok"), true)]))
}

#[tauri::command]
pub fn run_task(app: AppHandle, _task_id: String) -> CommandResult<Task> {
    let conn = open_db()?;
    let task = get_task_by_id(&conn, &_task_id)?;
    let project = get_project_by_id(&conn, &task.project_id)?;
    let workspace_root = if task.use_worktree {
        task.worktree_path
            .clone()
            .unwrap_or_else(|| project.directory.clone())
    } else {
        project.directory.clone()
    };
    let attachments = if task.attachments.is_empty() {
        String::new()
    } else {
        format!(
            "\n\n附加文件:\n{}",
            task.attachments
                .iter()
                .map(|file| format!("- {file}"))
                .collect::<Vec<_>>()
                .join("\n")
        )
    };
    let user_message_meta = build_attachment_meta_from_paths(&task.attachments);
    let prompt_with_skills = inject_skills_into_prompt(&workspace_root, &task.prompt)?;
    let prompt = format!("{}{}", prompt_with_skills.prompt, attachments);
    let applied_skills = prompt_with_skills.applied_skills;
    start_agent_run(
        app,
        task.id.clone(),
        task.project_id.clone(),
        workspace_root,
        prompt,
        applied_skills,
        task.agent_type.clone(),
        task.model.clone(),
        task.permission_mode.clone(),
        task.use_plan,
        task.prompt.clone(),
        user_message_meta,
    )?;
    get_task_by_id(&open_db()?, &_task_id)
}

#[tauri::command]
pub fn upload_chat_attachment(
    input: UploadChatAttachmentInput,
) -> CommandResult<UploadedChatAttachment> {
    let bytes = BASE64_STANDARD
        .decode(input.base64.as_bytes())
        .map_err(|_| BackendCommandError::new("附件内容解析失败"))?;
    if bytes.len() > MAX_ATTACHMENT_BYTES {
        return Err(BackendCommandError::new("附件不能超过 25MB"));
    }

    let attachment_dir = resolve_attachment_dir()?;
    fs::create_dir_all(&attachment_dir)?;

    let parsed_path = Path::new(&input.name);
    let extension = sanitize_extension(
        parsed_path
            .extension()
            .and_then(|value| value.to_str())
            .unwrap_or(""),
    )
    .unwrap_or_else(|| {
        extension_from_mime_type(input.mime_type.as_deref().unwrap_or("")).to_string()
    });
    let base_name = sanitize_base_name(&input.name);
    let file_name = format!(
        "{base_name}-{}-{}.{}",
        Utc::now().timestamp_millis(),
        &Uuid::new_v4().to_string()[..8],
        extension
    );
    let absolute_path = attachment_dir.join(file_name);
    fs::write(&absolute_path, &bytes)?;

    Ok(UploadedChatAttachment {
        path: absolute_path.to_string_lossy().to_string(),
        name: input.name,
        mime_type: input.mime_type.unwrap_or_default(),
        size: bytes.len() as u64,
    })
}

#[tauri::command]
pub fn get_chat_attachment_asset(
    input: ChatAttachmentAssetInput,
) -> CommandResult<ChatAttachmentAssetPayload> {
    let path = PathBuf::from(&input.path);
    if !path.exists() {
        return Err(BackendCommandError::new("附件不存在"));
    }

    let bytes = fs::read(&path)?;
    if bytes.len() > MAX_ATTACHMENT_BYTES {
        return Err(BackendCommandError::new("附件过大，无法预览"));
    }

    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .and_then(sanitize_extension)
        .unwrap_or_else(|| "bin".to_string());
    let mime_type = mime_type_from_extension(&extension);
    let data_url = format!(
        "data:{};base64,{}",
        mime_type,
        BASE64_STANDARD.encode(bytes),
    );

    Ok(ChatAttachmentAssetPayload { data_url })
}

#[tauri::command]
pub fn send_chat_message(
    app: AppHandle,
    input: SendChatMessageInput,
) -> CommandResult<HashMap<String, bool>> {
    let conn = open_db()?;
    let task = get_task_by_id(&conn, &input.task_id)?;
    let project = get_project_by_id(&conn, &task.project_id)?;
    let workspace_root = input
        .cwd
        .clone()
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| {
            if task.use_worktree {
                task.worktree_path
                    .clone()
                    .unwrap_or_else(|| project.directory.clone())
            } else {
                project.directory.clone()
            }
        });

    let attachments = input.attachments.unwrap_or_default();
    let normalized_message = input.message.unwrap_or_default();
    if normalized_message.trim().is_empty() && attachments.is_empty() {
        return Err(BackendCommandError::new("message or attachments required"));
    }

    let stored_message = if normalized_message.trim().is_empty() {
        format!("已附加 {} 个文件", attachments.len())
    } else {
        normalized_message.clone()
    };
    let user_message_meta = input
        .attachment_meta
        .filter(|items| !items.is_empty())
        .map(|items| json!({ "attachments": items }).to_string());

    let prompt = if attachments.is_empty() {
        normalized_message
    } else {
        format!(
            "{}\n\n附加文件:\n{}",
            normalized_message,
            attachments
                .iter()
                .map(|file| format!("- {file}"))
                .collect::<Vec<_>>()
                .join("\n")
        )
    };
    let prompt = inject_skills_into_prompt(&workspace_root, &prompt)?;
    let prompt_text = prompt.prompt;
    let applied_skills = prompt.applied_skills;

    let (default_permission, default_model) = get_agent_defaults(Some(
        input
            .agent_type
            .as_deref()
            .unwrap_or(task.agent_type.as_str()),
    ));

    start_agent_run(
        app,
        task.id.clone(),
        task.project_id.clone(),
        workspace_root,
        prompt_text,
        applied_skills,
        input.agent_type.unwrap_or(task.agent_type),
        input.model.unwrap_or_else(|| {
            if task.model.trim().is_empty() {
                default_model.to_string()
            } else {
                task.model
            }
        }),
        input.permission_mode.unwrap_or_else(|| {
            if task.permission_mode.trim().is_empty() {
                default_permission.to_string()
            } else {
                task.permission_mode
            }
        }),
        input.use_plan.unwrap_or(task.use_plan),
        stored_message,
        user_message_meta,
    )?;

    Ok(HashMap::from([(String::from("ok"), true)]))
}

#[tauri::command]
pub fn respond_runtime_permission(
    input: RespondRuntimePermissionInput,
) -> CommandResult<HashMap<String, bool>> {
    let action = input.action.trim().to_lowercase();
    if action != "approve" && action != "deny" {
        return Err(BackendCommandError::new("unsupported permission action"));
    }

    let Some((stdin, state, pending)) =
        take_runtime_permission_request(&input.task_id, &input.request_id)
    else {
        return Err(BackendCommandError::new("未找到待处理的权限请求"));
    };

    let payload = if action == "approve" {
        pending.approve_payload.clone()
    } else {
        pending.deny_payload.clone()
    }
    .ok_or_else(|| BackendCommandError::new("当前权限请求暂不支持该操作"))?;

    if let Err(error) = (|| -> CommandResult<()> {
        let mut stdin = stdin
            .lock()
            .map_err(|_| BackendCommandError::new("codex app-server stdin lock poisoned"))?;
        send_codex_app_server_payload(&mut *stdin, &payload)
    })() {
        remember_runtime_permission_request(
            &input.task_id,
            &pending.request_id,
            pending.approve_payload.clone(),
            pending.deny_payload.clone(),
        );
        return Err(error);
    }

    let summary = if action == "approve" {
        "已发送批准"
    } else {
        "已发送拒绝"
    };
    let output = Some(if action == "approve" {
        "本地已回写批准结果，等待运行时继续执行。".to_string()
    } else {
        "本地已回写拒绝结果，等待运行时处理。".to_string()
    });

    let assistant_message_id = {
        let mut snapshot = state
            .lock()
            .map_err(|_| BackendCommandError::new("assistant state lock poisoned"))?;
        update_runtime_permission_event(
            &mut snapshot,
            &pending.request_id,
            "completed",
            summary,
            output,
        );
        snapshot.assistant_message_id.clone()
    };

    let _ = persist_assistant_preview(&input.task_id, &assistant_message_id, &state);

    Ok(HashMap::from([(String::from("ok"), true)]))
}

#[tauri::command]
pub fn list_messages(input: MessageListInput) -> CommandResult<MessageListResponse> {
    let conn = open_db()?;
    let _task = get_task_by_id(&conn, &input.task_id)?;
    let limit = normalize_limit(input.limit);
    let mut rows = Vec::new();

    if let (Some(after_created_at), Some(after_id)) =
        (input.after_created_at.as_deref(), input.after_id.as_deref())
    {
        let mut stmt = conn.prepare(
            "
            SELECT * FROM messages
            WHERE task_id = ?
              AND (created_at > ? OR (created_at = ? AND id > ?))
            ORDER BY created_at ASC, id ASC
            LIMIT ?
            ",
        )?;
        let mapped = stmt.query_map(
            params![
                input.task_id,
                after_created_at,
                after_created_at,
                after_id,
                limit + 1
            ],
            |row| {
                let meta: Option<String> = row.get("meta")?;
                Ok(ChatMessage {
                    id: row.get("id")?,
                    task_id: row.get("task_id")?,
                    role: row.get("role")?,
                    content: row.get("content")?,
                    created_at: row.get("created_at")?,
                    meta: parse_json_value(meta),
                })
            },
        )?;
        for row in mapped {
            rows.push(row?);
        }
    } else if let (Some(before_created_at), Some(before_id)) = (
        input.before_created_at.as_deref(),
        input.before_id.as_deref(),
    ) {
        let mut stmt = conn.prepare(
            "
            SELECT * FROM messages
            WHERE task_id = ?
              AND (created_at < ? OR (created_at = ? AND id < ?))
            ORDER BY created_at DESC, id DESC
            LIMIT ?
            ",
        )?;
        let mapped = stmt.query_map(
            params![
                input.task_id,
                before_created_at,
                before_created_at,
                before_id,
                limit + 1
            ],
            |row| {
                let meta: Option<String> = row.get("meta")?;
                Ok(ChatMessage {
                    id: row.get("id")?,
                    task_id: row.get("task_id")?,
                    role: row.get("role")?,
                    content: row.get("content")?,
                    created_at: row.get("created_at")?,
                    meta: parse_json_value(meta),
                })
            },
        )?;
        for row in mapped {
            rows.push(row?);
        }
        rows.reverse();
    } else {
        let mut stmt = conn.prepare(
            "
            SELECT * FROM messages
            WHERE task_id = ?
            ORDER BY created_at DESC, id DESC
            LIMIT ?
            ",
        )?;
        let mapped = stmt.query_map(params![input.task_id, limit + 1], |row| {
            let meta: Option<String> = row.get("meta")?;
            Ok(ChatMessage {
                id: row.get("id")?,
                task_id: row.get("task_id")?,
                role: row.get("role")?,
                content: row.get("content")?,
                created_at: row.get("created_at")?,
                meta: parse_json_value(meta),
            })
        })?;
        for row in mapped {
            rows.push(row?);
        }
        rows.reverse();
    }

    let has_more = rows.len() as i64 > limit;
    let messages = if has_more {
        if input.after_created_at.is_some() && input.after_id.is_some() {
            rows.into_iter().take(limit as usize).collect::<Vec<_>>()
        } else {
            rows.into_iter().skip(1).collect::<Vec<_>>()
        }
    } else {
        rows
    };
    let oldest = messages.first().map(|message| MessageCursor {
        created_at: message.created_at.clone(),
        id: message.id.clone(),
    });
    let newest = messages.last().map(|message| MessageCursor {
        created_at: message.created_at.clone(),
        id: message.id.clone(),
    });

    Ok(MessageListResponse {
        messages,
        has_more,
        cursors: MessageListCursors { oldest, newest },
    })
}

#[tauri::command]
pub fn list_file_entries(input: ListFilesInput) -> CommandResult<FileListResponse> {
    let (resolved_root, resolved_target) =
        resolve_within_root(&input.directory, input.path.as_deref())?;
    let mut items = Vec::new();
    for entry in fs::read_dir(&resolved_target)? {
        let entry = entry?;
        let name = entry.file_name().to_string_lossy().to_string();
        if ignored_name(&name) {
            continue;
        }
        let metadata = entry.metadata()?;
        items.push(FileTreeItem {
            name,
            path: normalize_relative(&resolved_root, &entry.path()),
            kind: if metadata.is_dir() {
                "directory"
            } else {
                "file"
            }
            .to_string(),
            size: if metadata.is_dir() {
                None
            } else {
                Some(metadata.len())
            },
            modified_at: metadata
                .modified()
                .map(format_time)
                .unwrap_or_else(|_| now_iso()),
        });
    }
    items.sort_by(|a, b| match (a.kind.as_str(), b.kind.as_str()) {
        ("directory", "file") => std::cmp::Ordering::Less,
        ("file", "directory") => std::cmp::Ordering::Greater,
        _ => a.name.cmp(&b.name),
    });
    Ok(FileListResponse {
        root_name: resolved_root
            .file_name()
            .and_then(|value| value.to_str())
            .unwrap_or("")
            .to_string(),
        root_path: resolved_root.to_string_lossy().to_string(),
        path: normalize_relative(&resolved_root, &resolved_target),
        items,
    })
}

#[tauri::command]
pub fn search_project_files(
    input: SearchFilesInput,
) -> CommandResult<HashMap<String, Vec<ProjectFileSearchItem>>> {
    let (resolved_root, _) = resolve_within_root(&input.directory, None)?;
    Ok(HashMap::from([(
        String::from("items"),
        search_entries(&resolved_root, input.query.as_deref().unwrap_or_default())?,
    )]))
}

#[tauri::command]
pub fn search_skills(
    input: SearchSkillsInput,
) -> CommandResult<HashMap<String, Vec<SkillSearchItem>>> {
    let (resolved_root, _) = resolve_within_root(&input.directory, None)?;
    let normalized_query = input.query.unwrap_or_default().trim().to_lowercase();
    let mut items = discover_workspace_skills(&resolved_root)
        .into_iter()
        .filter(|item| {
            create_skill_search_score(&normalized_query, &item.name, &item.path, &item.source) > 0
        })
        .collect::<Vec<_>>();

    items.sort_by(|left, right| {
        create_skill_search_score(&normalized_query, &right.name, &right.path, &right.source)
            .cmp(&create_skill_search_score(
                &normalized_query,
                &left.name,
                &left.path,
                &left.source,
            ))
            .then_with(|| left.name.cmp(&right.name))
    });
    items.truncate(MAX_SEARCH_RESULTS);

    Ok(HashMap::from([(String::from("items"), items)]))
}

#[tauri::command]
pub fn read_skill_file(input: ReadSkillFileInput) -> CommandResult<FileReadResponse> {
    let (resolved_root, _) = resolve_within_root(&input.directory, None)?;
    let resolved_target = resolve_skill_file_for_workspace(&resolved_root, &input.path)?;
    let metadata = fs::metadata(&resolved_target)?;
    if !metadata.is_file() {
        return Err(BackendCommandError::new("not a file"));
    }

    let bytes = fs::read(&resolved_target)?;
    let preview_bytes = &bytes[..bytes.len().min(MAX_PREVIEW_BYTES)];
    let content = Some(String::from_utf8_lossy(preview_bytes).to_string());
    let extension = resolved_target
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_lowercase();

    Ok(FileReadResponse {
        path: resolved_target.to_string_lossy().to_string(),
        size: metadata.len(),
        extension: extension.clone(),
        mime_type: mime_type(&extension).to_string(),
        preview_kind: "text".to_string(),
        binary: false,
        truncated: bytes.len() > MAX_PREVIEW_BYTES,
        content,
    })
}

#[tauri::command]
pub fn get_skill_agent_links(
    input: SkillAgentLinkInput,
) -> CommandResult<Vec<SkillAgentLinkStatus>> {
    let (resolved_root, _) = resolve_within_root(&input.directory, None)?;
    let source_path = resolve_skill_file_for_workspace(&resolved_root, &input.path)?;
    let agents = ["codex-cli", "claude-code", "gemini-cli"];
    let mut items = Vec::new();
    for agent_type in agents {
        items.push(skill_link_status_for_agent(
            &resolved_root,
            &source_path,
            agent_type,
        )?);
    }
    Ok(items)
}

#[tauri::command]
pub fn enable_skill_for_agent(input: SkillAgentLinkInput) -> CommandResult<SkillAgentLinkStatus> {
    let (resolved_root, _) = resolve_within_root(&input.directory, None)?;
    let source_path = resolve_skill_file_for_workspace(&resolved_root, &input.path)?;
    sync_skill_to_agent(&resolved_root, &source_path, &input.agent_type)
}

#[tauri::command]
pub fn disable_skill_for_agent(input: SkillAgentLinkInput) -> CommandResult<SkillAgentLinkStatus> {
    let (resolved_root, _) = resolve_within_root(&input.directory, None)?;
    let source_path = resolve_skill_file_for_workspace(&resolved_root, &input.path)?;
    remove_skill_from_agent(&resolved_root, &source_path, &input.agent_type)
}

#[tauri::command]
pub fn read_project_file(input: ReadFileInput) -> CommandResult<FileReadResponse> {
    let (resolved_root, resolved_target) =
        resolve_within_root(&input.directory, Some(&input.path))?;
    let metadata = fs::metadata(&resolved_target)?;
    if !metadata.is_file() {
        return Err(BackendCommandError::new("not a file"));
    }
    let bytes = fs::read(&resolved_target)?;
    let preview_bytes = &bytes[..bytes.len().min(MAX_PREVIEW_BYTES)];
    let binary = is_probably_binary(preview_bytes);
    let extension = resolved_target
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_lowercase();
    let preview_kind = preview_kind(&extension, binary).to_string();
    let content = if preview_kind == "text" {
        Some(String::from_utf8_lossy(preview_bytes).to_string())
    } else {
        None
    };
    Ok(FileReadResponse {
        path: normalize_relative(&resolved_root, &resolved_target),
        size: metadata.len(),
        extension: extension.clone(),
        mime_type: mime_type(&extension).to_string(),
        preview_kind,
        binary,
        truncated: bytes.len() > MAX_PREVIEW_BYTES,
        content,
    })
}

#[tauri::command]
pub fn terminal_spawn(
    app: AppHandle,
    input: TerminalSpawnInput,
) -> CommandResult<TerminalSpawnResponse> {
    let terminal_id = input.terminal_id.trim().to_string();
    if terminal_id.is_empty() {
        return Err(BackendCommandError::new("终端 ID 不能为空"));
    }
    if get_terminal_session(&terminal_id).is_some() {
        return Err(BackendCommandError::new("终端会话已存在"));
    }

    let current_dir = resolve_terminal_directory(&input.cwd)?;
    let pty_system = native_pty_system();
    let pair = pty_system
        .openpty(PtySize {
            rows: 24,
            cols: 80,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|error| BackendCommandError::new(error.to_string()))?;

    let shell = resolve_terminal_shell();
    let mut command = CommandBuilder::new(shell);
    configure_terminal_spawn_command(
        &mut command,
        input
            .initial_command
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty()),
    );
    command.cwd(current_dir);

    let child = pair
        .slave
        .spawn_command(command)
        .map_err(|error| BackendCommandError::new(error.to_string()))?;
    drop(pair.slave);

    let writer = pair
        .master
        .take_writer()
        .map_err(|error| BackendCommandError::new(error.to_string()))?;
    let mut reader = pair
        .master
        .try_clone_reader()
        .map_err(|error| BackendCommandError::new(error.to_string()))?;

    let (write_tx, write_rx) = mpsc::channel::<Vec<u8>>();
    let session = Arc::new(Mutex::new(TerminalSession {
        write_tx,
        master: pair.master,
        child,
    }));

    if let Ok(mut map) = TERMINAL_SESSIONS.lock() {
        map.insert(terminal_id.clone(), session.clone());
    }

    thread::Builder::new()
        .name(format!("terminal-writer-{terminal_id}"))
        .spawn(move || {
            let mut writer = writer;
            while let Ok(data) = write_rx.recv() {
                if writer.write_all(&data).is_err() {
                    break;
                }
                let _ = writer.flush();
            }
        })
        .map_err(|error| BackendCommandError::new(error.to_string()))?;

    let app_handle = app.clone();
    let terminal_id_for_reader = terminal_id.clone();
    thread::Builder::new()
        .name(format!("terminal-reader-{terminal_id}"))
        .spawn(move || {
            let mut buffer = [0_u8; 8192];
            loop {
                match reader.read(&mut buffer) {
                    Ok(0) => break,
                    Ok(size) => {
                        emit_terminal_output(
                            &app_handle,
                            &terminal_id_for_reader,
                            String::from_utf8_lossy(&buffer[..size]).to_string(),
                        );
                    }
                    Err(_) => break,
                }
            }
            remove_terminal_session(&terminal_id_for_reader);
            emit_terminal_exit(&app_handle, &terminal_id_for_reader);
        })
        .map_err(|error| BackendCommandError::new(error.to_string()))?;

    Ok(TerminalSpawnResponse { terminal_id })
}

#[tauri::command]
pub fn terminal_write(input: TerminalWriteInput) -> CommandResult<HashMap<String, bool>> {
    let terminal_id = input.terminal_id.trim();
    let Some(session) = get_terminal_session(terminal_id) else {
        return Err(BackendCommandError::new("终端会话不存在"));
    };

    let tx = session
        .lock()
        .map_err(|_| BackendCommandError::new("终端会话锁定失败"))?
        .write_tx
        .clone();

    tx.send(input.data.into_bytes())
        .map_err(|_| BackendCommandError::new("写入终端失败"))?;

    Ok(HashMap::from([(String::from("ok"), true)]))
}

#[tauri::command]
pub fn terminal_resize(input: TerminalResizeInput) -> CommandResult<HashMap<String, bool>> {
    let terminal_id = input.terminal_id.trim();
    let Some(session) = get_terminal_session(terminal_id) else {
        return Ok(HashMap::from([(String::from("ok"), true)]));
    };

    let rows = input.rows.max(2);
    let cols = input.cols.max(2);
    session
        .lock()
        .map_err(|_| BackendCommandError::new("终端会话锁定失败"))?
        .master
        .resize(PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|error| BackendCommandError::new(error.to_string()))?;

    Ok(HashMap::from([(String::from("ok"), true)]))
}

#[tauri::command]
pub fn terminal_kill(input: TerminalKillInput) -> CommandResult<HashMap<String, bool>> {
    let Some(session) = remove_terminal_session(input.terminal_id.trim()) else {
        return Ok(HashMap::from([(String::from("ok"), true)]));
    };

    if let Ok(mut state) = session.lock() {
        let _ = state.child.kill();
    }

    Ok(HashMap::from([(String::from("ok"), true)]))
}

#[tauri::command]
pub fn execute_terminal_command(
    input: TerminalExecuteInput,
) -> CommandResult<TerminalExecuteResponse> {
    let command_text = input.command.trim();
    let current_dir = resolve_terminal_directory(&input.cwd)?;

    if command_text.is_empty() {
        return Err(BackendCommandError::new("命令不能为空"));
    }

    if command_text == "cd" || command_text.starts_with("cd ") {
        let next_cwd = resolve_cd_target(command_text.get(2..), &current_dir)?;
        return Ok(TerminalExecuteResponse {
            cwd: next_cwd,
            output: String::new(),
            exit_code: Some(0),
            error: None,
        });
    }

    let shell = if cfg!(target_os = "windows") {
        std::env::var("COMSPEC").unwrap_or_else(|_| "cmd.exe".to_string())
    } else {
        std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".to_string())
    };
    let args = if cfg!(target_os = "windows") {
        vec![
            "/d".to_string(),
            "/s".to_string(),
            "/c".to_string(),
            command_text.to_string(),
        ]
    } else {
        vec!["-lc".to_string(), normalize_terminal_command(command_text)]
    };

    let output = Command::new(shell)
        .args(args)
        .current_dir(&current_dir)
        .envs(std::env::vars())
        .env("PATH", merged_path_env())
        .env("TERM", "xterm-256color")
        .env("COLORTERM", "truecolor")
        .env("FORCE_COLOR", "1")
        .env("CLICOLOR_FORCE", "1")
        .env("GIT_PAGER", "cat")
        .output()?;

    let mut combined = String::new();
    combined.push_str(&String::from_utf8_lossy(&output.stdout));
    combined.push_str(&String::from_utf8_lossy(&output.stderr));

    Ok(TerminalExecuteResponse {
        cwd: current_dir,
        output: trim_terminal_output(&combined),
        exit_code: output.status.code(),
        error: None,
    })
}

#[tauri::command]
pub fn complete_terminal_command(
    input: TerminalCompleteInput,
) -> CommandResult<TerminalCompleteResponse> {
    let current_dir = resolve_terminal_directory(&input.cwd)?;
    let (token, before_token, is_command_position) = terminal_completion_context(&input.line);

    let completions = if is_command_position && !token.contains('/') {
        list_executable_commands(&token)
            .into_iter()
            .map(|item| (item.clone(), item))
            .collect::<Vec<_>>()
    } else {
        list_path_completions(&current_dir, &token)?
    };

    if completions.is_empty() {
        return Ok(TerminalCompleteResponse {
            line: input.line,
            suggestions: Vec::new(),
            truncated: false,
            error: None,
        });
    }

    let insertions = completions
        .iter()
        .map(|item| item.1.clone())
        .collect::<Vec<_>>();
    let common = longest_common_prefix(&insertions);

    let mut next_line = input.line.clone();
    if completions.len() == 1 {
        let only = &completions[0];
        next_line = format!(
            "{}{}{}",
            before_token,
            only.1,
            if only.0.ends_with('/') { "" } else { " " }
        );
    } else if common.len() > token.len() {
        next_line = format!("{before_token}{common}");
    }

    Ok(TerminalCompleteResponse {
        line: next_line,
        suggestions: completions
            .iter()
            .take(TERMINAL_COMPLETION_LIMIT)
            .map(|item| item.0.clone())
            .collect(),
        truncated: completions.len() > TERMINAL_COMPLETION_LIMIT,
        error: None,
    })
}

#[tauri::command]
pub fn start_service_process(input: ServiceControlInput) -> CommandResult<ServiceStatusResponse> {
    let current_dir = resolve_terminal_directory(&input.directory)?;
    let command_text = input.command.unwrap_or_default().trim().to_string();
    if command_text.is_empty() {
        return Err(BackendCommandError::new("启动命令不能为空"));
    }

    if let Some(existing) = get_service_process(&current_dir) {
        let existing_status = snapshot_service_status(&existing);
        if existing_status.status == "running" {
            return Err(BackendCommandError::new("服务已在运行，请先停止或重启"));
        }
    }

    let shell = if cfg!(target_os = "windows") {
        std::env::var("COMSPEC").unwrap_or_else(|_| "cmd.exe".to_string())
    } else {
        std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".to_string())
    };
    let args = if cfg!(target_os = "windows") {
        vec![
            "/d".to_string(),
            "/s".to_string(),
            "/c".to_string(),
            command_text.clone(),
        ]
    } else {
        vec!["-lc".to_string(), normalize_terminal_command(&command_text)]
    };

    let mut command = Command::new(shell);
    command
        .args(args)
        .current_dir(&current_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .envs(std::env::vars())
        .env("PATH", merged_path_env())
        .env("TERM", "xterm-256color")
        .env("COLORTERM", "truecolor")
        .env("FORCE_COLOR", "1")
        .env("CLICOLOR_FORCE", "1")
        .env("GIT_PAGER", "cat");

    #[cfg(unix)]
    unsafe {
        command.pre_exec(|| {
            libc::setpgid(0, 0);
            Ok(())
        });
    }

    let child = command.spawn()?;
    let pid = child.id();
    let shared_child = Arc::new(Mutex::new(child));
    let started_at = now_iso();
    let service = Arc::new(Mutex::new(ServiceProcessState {
        directory: current_dir.clone(),
        command: command_text.clone(),
        status: "running".to_string(),
        child: shared_child.clone(),
        pid,
        started_at: started_at.clone(),
        updated_at: started_at,
        exit_code: None,
        output: String::new(),
    }));

    if let Ok(mut map) = SERVICE_PROCESSES.lock() {
        map.insert(current_dir.clone(), service.clone());
    }

    let (stdout, stderr) = {
        let mut process = shared_child
            .lock()
            .map_err(|_| BackendCommandError::new("服务进程锁定失败"))?;
        (process.stdout.take(), process.stderr.take())
    };

    if let Some(stdout) = stdout {
        spawn_service_reader(service.clone(), stdout);
    }
    if let Some(stderr) = stderr {
        spawn_service_reader(service.clone(), stderr);
    }

    let service_for_wait = service.clone();
    let child_for_wait = shared_child.clone();
    thread::spawn(move || {
        let exit_code = wait_for_child_exit(&child_for_wait).ok().flatten();
        update_service_exit_state(&service_for_wait, exit_code);
    });

    Ok(snapshot_service_status(&service))
}

#[tauri::command]
pub fn stop_service_process(input: ServiceControlInput) -> CommandResult<ServiceStatusResponse> {
    let current_dir = resolve_terminal_directory(&input.directory)?;
    let Some(service) = get_service_process(&current_dir) else {
        return Ok(empty_service_status(current_dir));
    };

    let child = {
        let state = service
            .lock()
            .map_err(|_| BackendCommandError::new("服务状态读取失败"))?;
        state.child.clone()
    };

    stop_shared_child(&child);

    if let Ok(mut state) = service.lock() {
        state.status = "stopped".to_string();
        state.updated_at = now_iso();
    }

    Ok(snapshot_service_status(&service))
}

#[tauri::command]
pub fn restart_service_process(input: ServiceControlInput) -> CommandResult<ServiceStatusResponse> {
    let current_dir = resolve_terminal_directory(&input.directory)?;
    if let Some(existing) = get_service_process(&current_dir) {
        let child = {
            let state = existing
                .lock()
                .map_err(|_| BackendCommandError::new("服务状态读取失败"))?;
            state.child.clone()
        };
        stop_shared_child(&child);
        if let Ok(mut state) = existing.lock() {
            state.status = "stopped".to_string();
            state.updated_at = now_iso();
        }
        thread::sleep(Duration::from_millis(180));
    }

    start_service_process(ServiceControlInput {
        directory: current_dir,
        command: input.command,
    })
}

#[tauri::command]
pub fn get_service_process_status(
    input: ServiceControlInput,
) -> CommandResult<ServiceStatusResponse> {
    let current_dir = resolve_terminal_directory(&input.directory)?;
    let Some(service) = get_service_process(&current_dir) else {
        return Ok(empty_service_status(current_dir));
    };
    Ok(snapshot_service_status(&service))
}

#[tauri::command]
pub fn scan_repos() -> CommandResult<Vec<ScannedRepo>> {
    let home = home_dir().ok_or_else(|| BackendCommandError::new("无法解析用户目录"))?;
    let candidates = vec![
        home.clone(),
        home.join("Desktop"),
        home.join("Documents"),
        home.join("Projects"),
        home.join("Developer"),
        home.join("Code"),
        home.join("repos"),
        home.join("workspace"),
        home.join("work"),
    ];
    let mut repos = HashMap::<String, String>::new();
    for root in candidates {
        if !root.is_dir() {
            continue;
        }
        for entry in WalkDir::new(&root)
            .max_depth(3)
            .follow_links(false)
            .into_iter()
            .filter_map(Result::ok)
        {
            if entry.file_type().is_dir() && entry.file_name().to_string_lossy() == ".git" {
                if let Some(parent) = entry.path().parent() {
                    let directory = parent.to_string_lossy().to_string();
                    let name = parent
                        .file_name()
                        .and_then(|value| value.to_str())
                        .unwrap_or("repo")
                        .to_string();
                    repos.entry(directory).or_insert(name);
                }
            }
        }
    }
    let mut items = repos
        .into_iter()
        .map(|(directory, name)| ScannedRepo { name, directory })
        .collect::<Vec<_>>();
    items.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(items)
}

#[tauri::command]
pub fn validate_repo(directory: String) -> CommandResult<RepoValidationResult> {
    let valid = Path::new(&directory).join(".git").exists();
    Ok(RepoValidationResult {
        valid,
        error: if valid {
            None
        } else {
            Some("所选目录不是 Git 仓库".into())
        },
    })
}

#[tauri::command]
pub fn open_folder(input: OpenFolderInput) -> CommandResult<HashMap<String, bool>> {
    let target = input
        .path
        .clone()
        .unwrap_or_else(|| input.directory.clone());
    open_output_path(
        &target,
        input.reveal.unwrap_or(false),
        Some(&input.directory),
    )?;
    Ok(HashMap::from([(String::from("ok"), true)]))
}

#[tauri::command]
pub fn open_editor(input: OpenEditorInput) -> CommandResult<HashMap<String, bool>> {
    if input.directory.trim().is_empty() || input.editor.trim().is_empty() {
        return Err(BackendCommandError::new("目录和编辑器为必填项"));
    }
    #[cfg(target_os = "macos")]
    {
        let app_name = if input.editor == "custom" {
            input.custom_editor.trim().to_string()
        } else {
            editor_app_name(&input.editor).unwrap_or("").to_string()
        };
        if app_name.is_empty() {
            return Err(BackendCommandError::new("请先配置编辑器"));
        }
        run_command("open", &["-a", &app_name, &input.directory], None)?;
    }

    #[cfg(not(target_os = "macos"))]
    {
        return Err(BackendCommandError::new("当前平台暂未实现编辑器启动"));
    }

    Ok(HashMap::from([(String::from("ok"), true)]))
}

#[tauri::command]
pub fn get_git_status(input: GitStatusInput) -> CommandResult<GitStatusPayload> {
    collect_git_status(&input, true)
}

#[tauri::command]
pub fn get_git_branches(directory: String) -> CommandResult<GitBranchesPayload> {
    let trimmed = directory.trim();
    if trimmed.is_empty() {
        return Err(BackendCommandError::new("directory required"));
    }

    Ok(collect_git_branches(trimmed))
}

#[tauri::command]
pub fn get_git_diff(input: GitDiffInput) -> CommandResult<GitDiffResponse> {
    let mut args = vec![String::from("diff")];
    match input.section.as_str() {
        "staged" => args.push(String::from("--cached")),
        "committed" => {
            let target = input
                .target_branch
                .unwrap_or_else(|| get_base_branch(&input.directory));
            let diff_base = resolve_diff_base(&input.directory, &target);
            if !diff_base.is_empty() {
                args.push(diff_base);
            }
        }
        "commit" => {
            if let Some(reference) = input.ref_field.as_deref() {
                args.push(reference.to_string());
                args.push(String::from("^!"));
            }
        }
        _ => {}
    }
    if let Some(file) = input.file.as_deref() {
        args.push(String::from("--"));
        args.push(file.to_string());
    }
    let arg_refs = args.iter().map(String::as_str).collect::<Vec<_>>();
    Ok(GitDiffResponse {
        diff: run_git_allow_failure(&input.directory, &arg_refs),
    })
}

#[tauri::command]
pub fn get_git_suggestions(input: GitSuggestionsInput) -> CommandResult<GitSuggestions> {
    let conn = open_db()?;
    let settings = read_git_settings(&conn)?;
    let task = get_task_by_id(&conn, &input.task_id)?;
    let status = collect_git_status(
        &GitStatusInput {
            directory: input.directory.clone(),
            target_branch: input.target_branch.clone().or(task.target_branch.clone()),
            task_id: Some(input.task_id.clone()),
        },
        false,
    )?;
    let commit_files = status.staged_files.clone();
    let pr_files = if !status.committed_files.is_empty() {
        status.committed_files.clone()
    } else {
        status.staged_files.clone()
    };
    let pr_title = title_case_summary(&build_git_change_summary(&task.title, &task.prompt, &pr_files));
    let short_stat = build_change_short_stat(&pr_files);
    let changed_files = pr_files
        .iter()
        .map(|file| format!("- {}", file.path))
        .take(8)
        .collect::<Vec<_>>()
        .join("\n");
    let commit_message = if commit_files.is_empty() {
        String::new()
    } else {
        let default_commit = build_default_commit_message(&input.directory, &task.title, &task.prompt, &commit_files);
        if settings.auto_generate_commit_message {
            let commit_type = infer_commit_type(
                &format!("{} {}", task.title, task.prompt),
                &format!(
                    "{} {}",
                    pr_title,
                    commit_files
                        .iter()
                        .map(|file| file.path.as_str())
                        .collect::<Vec<_>>()
                        .join(" ")
                ),
            );
            let template_context = HashMap::from([
                ("taskTitle", task.title.clone()),
                ("taskPrompt", strip_markdown(&task.prompt)),
                (
                    "summary",
                    title_case_summary(&build_git_change_summary_for_directory(
                        &input.directory,
                        &task.title,
                        &task.prompt,
                        &commit_files,
                    )),
                ),
                (
                    "shortStat",
                    build_change_short_stat(&commit_files)
                        .if_empty_then(&format!("{} files changed", commit_files.len())),
                ),
                (
                    "currentBranch",
                    status.current_branch.clone().if_empty_then("HEAD"),
                ),
                (
                    "targetBranch",
                    status.base_branch.clone().if_empty_then("main"),
                ),
                (
                    "changedFiles",
                    commit_files
                        .iter()
                        .map(|file| file.path.as_str())
                        .collect::<Vec<_>>()
                        .join(", "),
                ),
                (
                    "changedFilesList",
                    commit_files
                        .iter()
                        .take(8)
                        .map(|file| format!("- {}", file.path))
                        .collect::<Vec<_>>()
                        .join("\n"),
                ),
                ("changedFileCount", commit_files.len().to_string()),
                ("commitType", commit_type.to_string()),
                ("defaultCommit", default_commit.clone()),
            ]);
            let rendered = if settings.use_custom_commit_prompt {
                let source = settings.custom_commit_prompt.trim();
                if source.is_empty() {
                    default_commit.clone()
                } else if source.contains('{') {
                    let mut rendered = source.to_string();
                    for (key, value) in &template_context {
                        rendered = rendered.replace(&format!("{{{key}}}"), value);
                    }
                    rendered.trim().to_string().if_empty_then(&default_commit)
                } else {
                    format!("{source} {default_commit}")
                        .trim()
                        .to_string()
                        .if_empty_then(&default_commit)
                }
            } else {
                default_commit.clone()
            };
            truncate_single_line(&rendered, 72).if_empty_then(&default_commit)
        } else {
            default_commit
        }
    };
    let pr_body_default = format!(
        "## Summary\n{}\n\n## Branches\n- Current: {}\n- Target: {}\n\n## Change Stats\n- {}\n\n## Files\n{}",
        if pr_title.trim().is_empty() { "Update project files." } else { &pr_title },
        if status.current_branch.trim().is_empty() { "HEAD" } else { &status.current_branch },
        if status.base_branch.trim().is_empty() { "main" } else { &status.base_branch },
        if short_stat.trim().is_empty() { "No stats available" } else { &short_stat },
        if changed_files.trim().is_empty() { "- No files listed" } else { &changed_files },
    );
    let pr_body = if settings.auto_generate_pr_description {
        if settings.use_custom_pr_prompt {
            let mut rendered = settings.custom_pr_prompt.trim().to_string();
            if rendered.is_empty() {
                pr_body_default.clone()
            } else if rendered.contains('{') {
                let template_context = HashMap::from([
                    (
                        "summary",
                        if pr_title.trim().is_empty() {
                            "Update project files.".to_string()
                        } else {
                            pr_title.clone()
                        },
                    ),
                    ("taskTitle", task.title.clone()),
                    ("taskPrompt", strip_markdown(&task.prompt)),
                    ("shortStat", short_stat.clone().if_empty_then("No stats available")),
                    (
                        "changedFiles",
                        pr_files
                            .iter()
                            .map(|file| file.path.as_str())
                            .collect::<Vec<_>>()
                            .join(", "),
                    ),
                    ("changedFilesList", changed_files.clone()),
                    ("changedFileCount", pr_files.len().to_string()),
                    ("currentBranch", status.current_branch.clone().if_empty_then("HEAD")),
                    ("targetBranch", status.base_branch.clone().if_empty_then("main")),
                    ("prTitle", pr_title.clone()),
                ]);
                for (key, value) in &template_context {
                    rendered = rendered.replace(&format!("{{{key}}}"), value);
                }
                rendered.trim().to_string().if_empty_then(&pr_body_default)
            } else {
                format!("{rendered}\n\n{pr_body_default}")
                    .trim()
                    .to_string()
                    .if_empty_then(&pr_body_default)
            }
        } else {
            pr_body_default.clone()
        }
    } else {
        pr_body_default.clone()
    };
    Ok(GitSuggestions {
        commit_message,
        pr_title,
        pr_body,
    })
}

#[tauri::command]
pub fn run_git_action(input: GitActionInput) -> CommandResult<Value> {
    let directory = input.directory.trim();
    if directory.is_empty() {
        return Err(BackendCommandError::new("directory required"));
    }

    let mut next_directory: Option<String> = None;
    let mut worktree_removed = false;

    match input.action.as_str() {
        "stage" => {
            let conn = open_db()?;
            let settings = read_git_settings(&conn)?;
            let _ = sync_git_ignore_settings_for_directory(directory, &settings)?;
            let file = input
                .file
                .as_deref()
                .ok_or_else(|| BackendCommandError::new("file required"))?;
            run_git(directory, &["add", "--", file])?;
        }
        "stage-all" => {
            let conn = open_db()?;
            let settings = read_git_settings(&conn)?;
            let _ = sync_git_ignore_settings_for_directory(directory, &settings)?;
            run_git(directory, &["add", "--all"])?;
        }
        "unstage" => {
            let file = input
                .file
                .as_deref()
                .ok_or_else(|| BackendCommandError::new("file required"))?;
            run_git(directory, &["restore", "--staged", "--", file])
                .or_else(|_| run_git(directory, &["reset", "HEAD", "--", file]))?;
        }
        "unstage-all" => {
            run_git(directory, &["restore", "--staged", "."])
                .or_else(|_| run_git(directory, &["reset", "HEAD", "--", "."]))?;
        }
        "discard" => {
            let file = input
                .file
                .as_deref()
                .ok_or_else(|| BackendCommandError::new("file required"))?;
            let tracked = run_git(directory, &["ls-files", "--error-unmatch", "--", file]).is_ok();
            if tracked {
                run_git(directory, &["restore", "--", file])
                    .or_else(|_| run_git(directory, &["checkout", "--", file]))?;
            } else {
                run_git(directory, &["clean", "-f", "--", file])?;
            }
        }
        "commit" => {
            let message = input
                .message
                .as_deref()
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .ok_or_else(|| BackendCommandError::new("commit message required"))?;
            let settings = {
                let conn = open_db()?;
                read_git_settings(&conn)?
            };
            ensure_git_identity(directory)?;
            if settings.bypass_git_hooks {
                run_git(directory, &["commit", "--no-verify", "-m", message])?;
            } else {
                run_git(directory, &["commit", "-m", message])?;
            }
        }
        "fetch" => {
            run_git(directory, &["fetch", "--all", "--prune"])?;
        }
        "pull" => {
            run_git(directory, &["pull", "--rebase", "--autostash"])?;
        }
        "push" => {
            let current_branch = run_git(directory, &["rev-parse", "--abbrev-ref", "HEAD"])?
                .trim()
                .to_string();
            let has_upstream = run_git(
                directory,
                &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"],
            )
            .is_ok();
            if has_upstream {
                run_git(directory, &["push"])?;
            } else {
                run_git(directory, &["push", "-u", "origin", &current_branch])?;
            }
        }
        "checkout-branch" => {
            let branch = input
                .branch
                .as_deref()
                .ok_or_else(|| BackendCommandError::new("branch required"))?;
            if input.scope.as_deref() == Some("remote") {
                let local_name = branch.trim().trim_start_matches("origin/").to_string();
                let local_exists =
                    !run_git_allow_failure(directory, &["branch", "--list", &local_name])
                        .trim()
                        .is_empty();
                if local_exists {
                    run_git(directory, &["checkout", &local_name])?;
                } else {
                    run_git(
                        directory,
                        &["checkout", "--track", "-b", &local_name, branch],
                    )?;
                }
            } else {
                run_git(directory, &["checkout", branch])?;
            }
        }
        "create-branch" => {
            let branch = input
                .branch
                .as_deref()
                .ok_or_else(|| BackendCommandError::new("branch required"))?;
            run_git(directory, &["checkout", "-b", branch.trim()])?;
        }
        "merge" => {
            let branch = input
                .branch
                .as_deref()
                .ok_or_else(|| BackendCommandError::new("branch required"))?;
            let current_branch = run_git(directory, &["rev-parse", "--abbrev-ref", "HEAD"])?
                .trim()
                .to_string();
            let (target_branch, worktree_path, temporary, project_root) =
                ensure_target_merge_worktree(directory, branch)?;

            let merge_result = run_git(&worktree_path, &["merge", &current_branch]);
            if merge_result.is_err() {
                let merge_in_progress = !run_git_allow_failure(
                    &worktree_path,
                    &["rev-parse", "-q", "--verify", "MERGE_HEAD"],
                )
                .trim()
                .is_empty();
                let conflict_files = run_git_allow_failure(
                    &worktree_path,
                    &["diff", "--name-only", "--diff-filter=U"],
                )
                .lines()
                .map(str::trim)
                .filter(|line| !line.is_empty())
                .map(ToString::to_string)
                .collect::<Vec<_>>();

                if merge_in_progress || !conflict_files.is_empty() {
                    return Err(BackendCommandError::with_payload(
                        "合并出现冲突，请选择手动解决或 AI 解决",
                        "merge_conflict",
                        json!({
                            "conflicts": conflict_files,
                            "worktreePath": worktree_path,
                            "currentBranch": current_branch,
                            "targetBranch": target_branch,
                        }),
                    ));
                }

                merge_result?;
            }

            if temporary {
                cleanup_temporary_merge_worktree(&project_root, &worktree_path);
            }

            if let Some(task_id) = input.task_id.as_deref() {
                let conn = open_db()?;
                let review_task = conn
                    .prepare("SELECT project_id, status, worktree_path, worktree_branch FROM tasks WHERE id = ?")?
                    .query_row([task_id], |row| {
                        Ok((
                            row.get::<_, String>(0)?,
                            row.get::<_, Option<String>>(1)?,
                            row.get::<_, Option<String>>(2)?,
                            row.get::<_, Option<String>>(3)?,
                        ))
                    })
                    .optional()?;

                if let Some((project_id, _status, worktree_path_opt, worktree_branch_opt)) =
                    review_task
                {
                    conn.execute(
                        "UPDATE tasks SET status = 'completed', completed_at = ? WHERE id = ?",
                        params![now_iso(), task_id],
                    )?;

                    let settings = read_git_settings(&conn)?;
                    if settings.delete_local_branch_after_merge
                        && worktree_path_opt.as_deref() == Some(directory)
                        && worktree_branch_opt.as_deref() == Some(current_branch.as_str())
                    {
                        let project = get_project_by_id(&conn, &project_id)?;
                        remove_task_worktree(
                            &project.directory,
                            worktree_path_opt.as_deref(),
                            worktree_branch_opt.as_deref(),
                            &settings,
                        );
                        conn.execute(
                            "UPDATE tasks SET use_worktree = 0, worktree_branch = NULL, worktree_path = NULL WHERE id = ?",
                            [task_id],
                        )?;
                        next_directory = Some(project.directory);
                        worktree_removed = true;
                    }
                }
            }
        }
        "sync-target" => {
            let branch = input
                .branch
                .as_deref()
                .ok_or_else(|| BackendCommandError::new("branch required"))?;
            let current_branch = run_git(directory, &["rev-parse", "--abbrev-ref", "HEAD"])?
                .trim()
                .to_string();
            let _ = run_git_allow_failure(directory, &["fetch", "--all", "--prune"]);
            let source_branch = resolve_sync_source_branch(directory, branch)?;
            if source_branch == current_branch {
                return Err(BackendCommandError::new("目标分支和当前分支相同，无需同步"));
            }

            let merge_result = run_git(
                directory,
                &["merge", "--no-edit", "--autostash", &source_branch],
            );
            if merge_result.is_err() {
                let merge_in_progress = !run_git_allow_failure(
                    directory,
                    &["rev-parse", "-q", "--verify", "MERGE_HEAD"],
                )
                .trim()
                .is_empty();
                let conflict_files = run_git_allow_failure(
                    directory,
                    &["diff", "--name-only", "--diff-filter=U"],
                )
                .lines()
                .map(str::trim)
                .filter(|line| !line.is_empty())
                .map(ToString::to_string)
                .collect::<Vec<_>>();

                if merge_in_progress || !conflict_files.is_empty() {
                    return Err(BackendCommandError::with_payload(
                        "同步目标分支出现冲突，请选择手动解决或 AI 解决",
                        "merge_conflict",
                        json!({
                            "conflicts": conflict_files,
                            "worktreePath": directory,
                            "currentBranch": current_branch,
                            "targetBranch": source_branch,
                            "operation": "sync_from_target",
                        }),
                    ));
                }

                merge_result?;
            }
        }
        "abort-merge" => {
            let branch = input
                .branch
                .as_deref()
                .ok_or_else(|| BackendCommandError::new("branch required"))?;
            let current_merge_in_progress = !run_git_allow_failure(
                directory,
                &["rev-parse", "-q", "--verify", "MERGE_HEAD"],
            )
            .trim()
            .is_empty();
            if current_merge_in_progress {
                run_git(directory, &["merge", "--abort"])?;
            } else {
                let (_, worktree) = find_target_worktree(directory, branch)?;
                let worktree_path =
                    worktree.ok_or_else(|| BackendCommandError::new("当前没有进行中的合并"))?;
                let project_root = get_project_root(directory);
                let merge_root = get_merge_worktree_root(&project_root);
                run_git(&worktree_path, &["merge", "--abort"])?;
                if worktree_path.starts_with(merge_root.to_string_lossy().as_ref()) {
                    cleanup_temporary_merge_worktree(&project_root, &worktree_path);
                }
            }
        }
        _ => return Err(BackendCommandError::new("unknown action")),
    }

    let include_branches = input.action != "merge";
    let status = collect_git_status(
        &GitStatusInput {
            directory: next_directory
                .clone()
                .unwrap_or_else(|| directory.to_string()),
            target_branch: input.branch.clone(),
            task_id: input.task_id.clone(),
        },
        include_branches,
    )?;
    let mut payload = serde_json::to_value(status)
        .map_err(|error| BackendCommandError::new(error.to_string()))?;
    if let Some(map) = payload.as_object_mut() {
        map.insert(
            "next_directory".to_string(),
            next_directory.map(Value::String).unwrap_or(Value::Null),
        );
        map.insert(
            "worktree_removed".to_string(),
            Value::Bool(worktree_removed),
        );
    }
    Ok(payload)
}
