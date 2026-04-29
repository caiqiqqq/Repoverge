"use client"

import { forwardRef, memo, useEffect, useImperativeHandle, useState } from "react"
import { createPortal } from "react-dom"
import type { AgentType, CreateProjectInput, CreateTaskInput, Project, Task } from "@/types"
import { ProjectDialog } from "@/components/project-dialog"
import { TaskDialog } from "@/components/task-dialog"

type ProjectDialogState = {
  project?: Project
} | null

type TaskDialogState = {
  projectId: string
  projectDirectory: string
  defaultAgent: AgentType
  task?: Task
} | null

export interface DialogHostRef {
  openCreateProject: () => void
  openEditProject: (project: Project) => void
  openCreateTask: (config: Omit<NonNullable<TaskDialogState>, "task">) => void
  openEditTask: (config: NonNullable<TaskDialogState>) => void
  closeProject: () => void
  closeTask: () => void
}

interface Props {
  onSaveProject: (project: Project | undefined, data: CreateProjectInput) => Promise<boolean>
  onSaveTask: (task: Task | undefined, data: CreateTaskInput, runNow?: boolean) => Promise<boolean>
}

const DialogHost = memo(forwardRef<DialogHostRef, Props>(function DialogHost(
  { onSaveProject, onSaveTask },
  ref
) {
  const [mounted, setMounted] = useState(false)
  const [projectDialog, setProjectDialog] = useState<ProjectDialogState>(null)
  const [taskDialog, setTaskDialog] = useState<TaskDialogState>(null)

  useEffect(() => {
    setMounted(true)
  }, [])

  useImperativeHandle(ref, () => ({
    openCreateProject: () => setProjectDialog({}),
    openEditProject: (project) => setProjectDialog({ project }),
    openCreateTask: (config) => setTaskDialog(config),
    openEditTask: (config) => setTaskDialog(config),
    closeProject: () => setProjectDialog(null),
    closeTask: () => setTaskDialog(null),
  }), [])

  if (!mounted) return null

  return createPortal(
    <>
      {projectDialog && (
        <ProjectDialog
          project={projectDialog.project}
          onSave={async (data) => {
            const shouldClose = await onSaveProject(projectDialog.project, data)
            if (shouldClose) setProjectDialog(null)
          }}
          onClose={() => setProjectDialog(null)}
        />
      )}
      {taskDialog && (
        <TaskDialog
          projectId={taskDialog.projectId}
          projectDirectory={taskDialog.projectDirectory}
          defaultAgent={taskDialog.defaultAgent}
          task={taskDialog.task}
          onSave={async (data, runNow) => {
            const shouldClose = await onSaveTask(taskDialog.task, data, runNow)
            if (shouldClose) setTaskDialog(null)
          }}
          onClose={() => setTaskDialog(null)}
        />
      )}
    </>,
    document.body
  )
}))

export { DialogHost }
