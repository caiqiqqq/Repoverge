export type ProjectEditor =
  | "vscode"
  | "vscodium"
  | "cursor"
  | "windsurf"
  | "code-server"
  | "antigravity"
  | "webstorm"
  | "pycharm"
  | "intellij"
  | "zed"
  | "xcode"
  | "sublime-text"
  | "custom"

export interface EditorOption {
  value: ProjectEditor
  label: string
  macAppName?: string
  winCommand?: string
  linuxCommand?: string
}

export const EDITOR_OPTIONS: EditorOption[] = [
  { value: "vscode", label: "VS Code", macAppName: "Visual Studio Code", winCommand: "Code.exe", linuxCommand: "code" },
  { value: "vscodium", label: "VSCodium", macAppName: "VSCodium", winCommand: "VSCodium.exe", linuxCommand: "codium" },
  { value: "cursor", label: "Cursor", macAppName: "Cursor", winCommand: "Cursor.exe", linuxCommand: "cursor" },
  { value: "windsurf", label: "Windsurf", macAppName: "Windsurf", winCommand: "Windsurf.exe", linuxCommand: "windsurf" },
  { value: "code-server", label: "code-server", macAppName: "Code Server", winCommand: "code-server.cmd", linuxCommand: "code-server" },
  { value: "antigravity", label: "Antigravity", macAppName: "Antigravity", winCommand: "Antigravity.exe", linuxCommand: "antigravity" },
  { value: "webstorm", label: "WebStorm", macAppName: "WebStorm", winCommand: "webstorm64.exe", linuxCommand: "webstorm" },
  { value: "pycharm", label: "PyCharm", macAppName: "PyCharm", winCommand: "pycharm64.exe", linuxCommand: "pycharm" },
  { value: "intellij", label: "IntelliJ IDEA", macAppName: "IntelliJ IDEA", winCommand: "idea64.exe", linuxCommand: "idea" },
  { value: "zed", label: "Zed", macAppName: "Zed", winCommand: "Zed.exe", linuxCommand: "zed" },
  { value: "xcode", label: "Xcode", macAppName: "Xcode" },
  { value: "sublime-text", label: "Sublime Text", macAppName: "Sublime Text", winCommand: "sublime_text.exe", linuxCommand: "subl" },
  { value: "custom", label: "自定义" },
]

export function getEditorLabel(editor?: string | null) {
  return EDITOR_OPTIONS.find((option) => option.value === editor)?.label ?? "VS Code"
}
