"use client"

import type { MouseEvent as ReactMouseEvent } from "react"
import { memo } from "react"
import {
  ChevronDown,
  ChevronRight,
  FolderOpen,
  Layers,
  Loader2,
  MoreHorizontal,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Settings,
  StopCircle,
  Trash2,
} from "lucide-react"
import type { AgentType, Project, Task } from "@/types"
import type { ProjectListItem } from "@/lib/backend/client"
import { cn } from "@/lib/utils"

type TaskStatus = "pending" | "queued" | "running" | "reviewing" | "completed" | "cancelled"

type StatusGroup = {
  label: string
  statuses: TaskStatus[]
  color: string
  dotColor: string
}

interface ProjectSidebarProps {
  width: number
  projects: ProjectListItem[]
  selectedProjId: string | null
  projectSearch: string
  projectContextMenu: { x: number; y: number; project: ProjectListItem } | null
  onProjectSearchChange: (value: string) => void
  onProjectSelect: (projectId: string) => void
  onProjectContextMenu: (event: ReactMouseEvent, project: ProjectListItem) => void
  onCloseProjectContextMenu: () => void
  onOpenCreateProject: () => void
  onOpenProjectInFolder: (directory: string) => void
  onEditProject: (project: Project) => void
  onDeleteProject: (project: Project) => void
  onOpenSettings: () => void
}

function ProjectSidebarComponent({
  width,
  projects,
  selectedProjId,
  projectSearch,
  projectContextMenu,
  onProjectSearchChange,
  onProjectSelect,
  onProjectContextMenu,
  onCloseProjectContextMenu,
  onOpenCreateProject,
  onOpenProjectInFolder,
  onEditProject,
  onDeleteProject,
  onOpenSettings,
}: ProjectSidebarProps) {
  return (
    <aside
      className="flex shrink-0 flex-col bg-[var(--vibe-surface-elevated)]"
      style={{ width }}
    >
      <div className="flex items-center justify-between px-3 py-3">
        <div className="flex items-center gap-1.5">
          <Layers size={15} className="text-amber-400" />
          <span className="text-sm font-semibold text-[var(--vibe-text-primary)]">Repoverge</span>
        </div>
        <button
          onClick={onOpenCreateProject}
          className="rounded p-0.5 text-[var(--vibe-text-muted)] hover:bg-[var(--vibe-border)] hover:text-[var(--vibe-text-body)]"
          title="新建项目"
        >
          <Plus size={14} />
        </button>
      </div>

      <div className="px-2 py-2">
        <div className="flex items-center gap-1.5 rounded bg-[var(--vibe-surface-soft)] px-2 py-1">
          <Search size={11} className="shrink-0 text-[var(--vibe-text-dim)]" />
          <input
            className="flex-1 bg-transparent text-xs text-[var(--vibe-text-secondary)] placeholder:text-[var(--vibe-text-ghost)] outline-none"
            placeholder="搜索项目..."
            value={projectSearch}
            onChange={(event) => onProjectSearchChange(event.target.value)}
          />
        </div>
      </div>

      <nav className="flex-1 overflow-y-auto py-1">
        {projects.length === 0 ? (
          <p className="px-3 py-4 text-center text-xs text-[var(--vibe-text-faint)]">暂无项目</p>
        ) : (
          projects.map((project) => (
            <div
              key={project.id}
              onClick={() => onProjectSelect(project.id)}
              onContextMenu={(event) => onProjectContextMenu(event, project)}
              title={project.description || undefined}
              className={cn(
                "group mx-1 my-0.5 flex cursor-pointer items-center justify-between gap-1 rounded px-3 py-1.5",
                selectedProjId === project.id
                  ? "bg-[var(--vibe-border)] text-[var(--vibe-text-primary)]"
                  : "text-[var(--vibe-text-muted)] hover:bg-[var(--vibe-surface-soft)] hover:text-[var(--vibe-text-body)]"
              )}
            >
              <span className="flex-1 truncate text-xs">{project.name}</span>
              <div className="flex shrink-0 items-center gap-1.5">
                {project.running_count > 0 && (
                  <span className="flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-amber-500 px-1 text-[10px] font-semibold text-white">
                    {project.running_count}
                  </span>
                )}
                {project.task_count > 0 && project.task_count !== project.running_count && (
                  <span
                    className={cn(
                      "rounded px-1.5 py-0.5 text-[11px] font-medium",
                      selectedProjId === project.id
                        ? "bg-zinc-600 text-[#d4d4d0]"
                        : "bg-[var(--vibe-border)] text-[var(--vibe-text-muted)]"
                    )}
                  >
                    {project.task_count}
                  </span>
                )}
              </div>
            </div>
          ))
        )}
      </nav>

      {projectContextMenu && (
        <>
          <div className="fixed inset-0 z-40" onMouseDown={onCloseProjectContextMenu} />
          <div
            className="fixed z-50 w-40 rounded border border-[var(--vibe-border-strong)] bg-[var(--vibe-surface-elevated)] py-1 shadow-xl"
            style={{ left: projectContextMenu.x, top: projectContextMenu.y }}
            onMouseDown={(event) => event.stopPropagation()}
          >
            <button
              onClick={() => onOpenProjectInFolder(projectContextMenu.project.directory)}
              className="flex w-full items-center gap-2 px-3 py-1.5 text-xs text-[var(--vibe-text-secondary)] hover:bg-[var(--vibe-border)]"
            >
              <FolderOpen size={12} /> 在文件夹中查看
            </button>
            <button
              onClick={() => onEditProject(projectContextMenu.project)}
              className="flex w-full items-center gap-2 px-3 py-1.5 text-xs text-[var(--vibe-text-secondary)] hover:bg-[var(--vibe-border)]"
            >
              <Pencil size={12} /> 编辑项目
            </button>
            <button
              onClick={() => onDeleteProject(projectContextMenu.project)}
              className="flex w-full items-center gap-2 px-3 py-1.5 text-xs text-red-400 hover:bg-[var(--vibe-border)]"
            >
              <Trash2 size={12} /> 删除项目
            </button>
          </div>
        </>
      )}

      <div className="flex items-center justify-between border-t bg-[var(--vibe-surface-elevated)] px-3 py-2" style={{ borderTopColor: "var(--vibe-session-divider)" }}>
        <div className="flex items-center gap-1.5">
          <button
            onClick={onOpenSettings}
            className="rounded-md p-1 text-[var(--vibe-text-dim)] transition-colors hover:bg-[var(--vibe-surface-soft)] hover:text-[var(--vibe-text-secondary)]"
            title="设置"
          >
            <Settings size={13} />
          </button>
        </div>
        <span className="text-[10px] text-[var(--vibe-text-ghost)]">v1.0.0</span>
      </div>
    </aside>
  )
}

export const ProjectSidebar = memo(ProjectSidebarComponent)

interface TaskSidebarProps {
  width: number
  selectedProject: ProjectListItem | undefined
  selectedTaskId: string | null
  taskSearch: string
  statusGroups: StatusGroup[]
  tasksByStatus: Record<TaskStatus, Task[]>
  collapsedGroups: Set<string>
  dropTargetGroup: string | null
  draggingTaskId: string | null
  openTaskMenu: string | null
  onTaskSearchChange: (value: string) => void
  onRefreshTasks: () => void
  onOpenCreateTask: () => void
  onToggleGroup: (label: string) => void
  onSelectTask: (task: Task, isSelected: boolean) => void
  onStartTaskDrag: (taskId: string, event: ReactMouseEvent) => void
  onToggleTaskMenu: (taskId: string, event: ReactMouseEvent) => void
  onCancelTask: (taskId: string) => void
  onEditTask: (task: Task) => void
  onDeleteTask: (taskId: string) => void
}

function TaskSidebarComponent({
  width,
  selectedProject,
  selectedTaskId,
  taskSearch,
  statusGroups,
  tasksByStatus,
  collapsedGroups,
  dropTargetGroup,
  draggingTaskId,
  openTaskMenu,
  onTaskSearchChange,
  onRefreshTasks,
  onOpenCreateTask,
  onToggleGroup,
  onSelectTask,
  onStartTaskDrag,
  onToggleTaskMenu,
  onCancelTask,
  onEditTask,
  onDeleteTask,
}: TaskSidebarProps) {
  return (
    <div
      className="flex shrink-0 flex-col bg-[var(--vibe-surface)]"
      style={{ width }}
    >
      <div className="flex shrink-0 items-center justify-between gap-1 px-2 py-2">
        <div className="flex items-center gap-1">
          <button
            onClick={onRefreshTasks}
            className="rounded p-1 text-[var(--vibe-text-dim)] hover:bg-[var(--vibe-border)] hover:text-[var(--vibe-text-secondary)]"
            title="刷新"
          >
            <RefreshCw size={13} />
          </button>
        </div>
        {selectedProject && (
          <button
            onClick={onOpenCreateTask}
            className="flex items-center gap-1 rounded bg-amber-600 px-2 py-1 text-[11px] font-medium text-white hover:bg-amber-500"
          >
            <Plus size={11} /> 新建任务
          </button>
        )}
      </div>

      <div className="shrink-0 px-2 py-1.5">
        <div className="flex items-center gap-1.5 rounded bg-[var(--vibe-surface-soft)] px-2 py-1">
          <Search size={11} className="shrink-0 text-[var(--vibe-text-faint)]" />
          <input
            className="flex-1 bg-transparent text-xs text-[var(--vibe-text-secondary)] placeholder:text-[var(--vibe-text-ghost)] outline-none"
            placeholder="搜索任务..."
            value={taskSearch}
            onChange={(event) => onTaskSearchChange(event.target.value)}
          />
        </div>
      </div>

      <div className="flex-1 overflow-y-auto">
        {!selectedProject ? (
          <p className="px-3 py-6 text-center text-xs text-[var(--vibe-text-faint)]">选择项目查看任务</p>
        ) : (
          statusGroups.map((group) => {
            const groupTasks = group.statuses.flatMap((status) => tasksByStatus[status] ?? [])
            const hasActiveTasks = groupTasks.some((task) => ["queued", "running"].includes(task.status))
            const isCollapsed = collapsedGroups.has(group.label)
            const isDropTarget = dropTargetGroup === group.statuses[0] && draggingTaskId !== null

            return (
              <div
                key={group.label}
                data-drop-status={group.statuses[0]}
                className={cn(
                  "min-h-[36px] transition-colors",
                  isDropTarget && "rounded-lg bg-[var(--vibe-border)]/30 outline outline-1 outline-dashed outline-zinc-500"
                )}
              >
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => onToggleGroup(group.label)}
                  data-drop-status={group.statuses[0]}
                  className="flex w-full cursor-pointer select-none items-center gap-2 px-3 py-1.5 text-left hover:bg-[var(--vibe-surface-soft)]"
                >
                  <div className={cn("h-2 w-2 shrink-0 rounded-sm", group.dotColor, hasActiveTasks && "animate-pulse")} />
                  <span className="flex-1 text-xs font-medium text-[var(--vibe-text-secondary)]">{group.label}</span>
                  {isCollapsed
                    ? <ChevronRight size={11} className="shrink-0 text-[var(--vibe-text-faint)]" />
                    : <ChevronDown size={11} className="shrink-0 text-[var(--vibe-text-faint)]" />
                  }
                </div>

                {!isCollapsed && (
                  <div data-drop-status={group.statuses[0]} className="min-h-[24px]">
                    {groupTasks.length === 0 ? (
                      <p className="px-4 py-3 text-[11px] text-[var(--vibe-text-ghost)]" data-drop-status={group.statuses[0]}>
                        暂无任务
                      </p>
                    ) : (
                      groupTasks.map((task) => {
                        const isRunning = ["running", "queued"].includes(task.status)
                        const isSelected = selectedTaskId === task.id

                        return (
                          <div
                            key={task.id}
                            onClick={() => onSelectTask(task, isSelected)}
                            onMouseDown={(event) => onStartTaskDrag(task.id, event)}
                            className={cn(
                              "mx-1 my-0.5 flex cursor-grab items-center gap-2 rounded-r border-l-2 px-3 py-2 transition-opacity active:cursor-grabbing",
                              group.color,
                              isSelected
                                ? "bg-[var(--vibe-border)] text-[var(--vibe-text-primary)]"
                                : "border-opacity-40 bg-transparent text-[var(--vibe-text-muted)] hover:bg-[var(--vibe-surface-soft)] hover:text-[var(--vibe-text-body)]",
                              draggingTaskId === task.id && "opacity-40"
                            )}
                          >
                            <div className="flex min-w-0 flex-1 items-center gap-1.5">
                              {isRunning && <Loader2 size={11} className="shrink-0 animate-spin text-amber-400" />}
                              <span className="flex-1 truncate text-xs">{task.title}</span>
                            </div>
                            <div
                              className="relative shrink-0"
                              data-no-drag
                              onMouseDown={(event) => event.stopPropagation()}
                              onClick={(event) => onToggleTaskMenu(task.id, event)}
                            >
                              <button className="rounded p-0.5 text-[var(--vibe-text-faint)] hover:bg-zinc-600 hover:text-[var(--vibe-text-secondary)]">
                                <MoreHorizontal size={12} />
                              </button>
                              {openTaskMenu === task.id && (
                                <div className="absolute right-0 top-5 z-50 w-32 rounded border border-[var(--vibe-border-strong)] bg-[var(--vibe-surface-elevated)] py-1 shadow-xl">
                                  {isRunning && (
                                    <button
                                      onClick={(event) => {
                                        event.stopPropagation()
                                        onCancelTask(task.id)
                                      }}
                                      className="flex w-full items-center gap-2 px-3 py-1.5 text-xs text-red-400 hover:bg-[var(--vibe-border)]"
                                    >
                                      <StopCircle size={11} /> 取消
                                    </button>
                                  )}
                                  {!isRunning && (
                                    <button
                                      onClick={(event) => {
                                        event.stopPropagation()
                                        onEditTask(task)
                                      }}
                                      className="flex w-full items-center gap-2 px-3 py-1.5 text-xs text-[var(--vibe-text-secondary)] hover:bg-[var(--vibe-border)]"
                                    >
                                      <Pencil size={11} /> 编辑
                                    </button>
                                  )}
                                  <button
                                    onClick={(event) => {
                                      event.stopPropagation()
                                      onDeleteTask(task.id)
                                    }}
                                    className="flex w-full items-center gap-2 px-3 py-1.5 text-xs text-red-400 hover:bg-[var(--vibe-border)]"
                                  >
                                    <Trash2 size={11} /> 删除
                                  </button>
                                </div>
                              )}
                            </div>
                          </div>
                        )
                      })
                    )}
                  </div>
                )}
              </div>
            )
          })
        )}
      </div>
    </div>
  )
}

export const TaskSidebar = memo(TaskSidebarComponent)
