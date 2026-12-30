import { useState, type ReactNode } from "react";
import { FaDownload, FaPause, FaPlay, FaTimes } from "react-icons/fa";
import { cancelDownloadTask, pauseDownloadTask } from "./backend";
import { ActionButton } from "./components";
import { kbApp } from "./effect/live";
import { t } from "./i18n";
import type { TaskStatus } from "./types";

export function isTaskMatchingTarget(
  task: TaskStatus | undefined | null,
  targetId: string,
  actionKind?: string,
  fallbackMatch = false,
): boolean {
  if (!task || (task.status !== "running" && task.status !== "paused")) {
    return false;
  }
  if (task.targetId) {
    if (task.targetId !== targetId) return false;
    if (actionKind && task.actionKind && task.actionKind !== actionKind) return false;
    return true;
  }
  return fallbackMatch;
}

export function DownloadTaskControls({
  targetId,
  actionKind,
  task,
  optimisticBusy = false,
  defaultResumable = true,
  fallbackMatch = false,
  onResume,
  idleNode,
}: {
  targetId: string;
  actionKind?: string;
  task: TaskStatus | undefined | null;
  optimisticBusy?: boolean;
  defaultResumable?: boolean;
  fallbackMatch?: boolean;
  onResume: () => void;
  idleNode: ReactNode;
}) {
  const [ctrlBusy, setCtrlBusy] = useState<"pause" | "cancel" | null>(null);
  const matched = isTaskMatchingTarget(task, targetId, actionKind, fallbackMatch);
  const isPausedHere = matched && task?.status === "paused";
  const isRunningHere = (matched && task?.status === "running") || (!matched && optimisticBusy);

  const invokePause = async () => {
    if (ctrlBusy) return;
    setCtrlBusy("pause");
    try {
      const next = await pauseDownloadTask();
      if (next && typeof next === "object" && "runtime" in next) {
        kbApp.receiveServerState(next);
      } else {
        await kbApp.refreshNow();
      }
    } catch {
      await kbApp.refreshNow();
    } finally {
      setCtrlBusy(null);
    }
  };

  const invokeCancel = async () => {
    if (ctrlBusy) return;
    setCtrlBusy("cancel");
    try {
      const next = await cancelDownloadTask();
      if (next && typeof next === "object" && "runtime" in next) {
        kbApp.receiveServerState(next);
      } else {
        await kbApp.refreshNow();
      }
    } catch {
      await kbApp.refreshNow();
    } finally {
      setCtrlBusy(null);
    }
  };

  if (isPausedHere) {
    return (
      <>
        <ActionButton
          variant="primary"
          disabled={ctrlBusy !== null}
          onClick={onResume}
        >
          <FaPlay aria-hidden="true" /> {t("taskResumeBtn")}
        </ActionButton>
        <ActionButton
          variant="danger"
          disabled={ctrlBusy !== null}
          onClick={() => void invokeCancel()}
        >
          <FaTimes aria-hidden="true" />{" "}
          {ctrlBusy === "cancel" ? t("taskCancellingBtn") : t("commonCancel")}
        </ActionButton>
      </>
    );
  }

  if (isRunningHere) {
    const serverRunning = matched && task?.status === "running";
    const canCancel = serverRunning ? task?.cancellable !== false : true;
    const canPause = serverRunning ? Boolean(task?.resumable) : defaultResumable;
    if (!canCancel) {
      return (
        <ActionButton variant="primary" disabled={true}>
          <FaDownload aria-hidden="true" /> {t("assetDownloading")}
        </ActionButton>
      );
    }
    return (
      <>
        {canPause && (
          <ActionButton
            disabled={ctrlBusy !== null}
            onClick={() => void invokePause()}
          >
            <FaPause aria-hidden="true" />{" "}
            {ctrlBusy === "pause" ? t("taskPausingBtn") : t("taskPauseBtn")}
          </ActionButton>
        )}
        <ActionButton
          variant="danger"
          disabled={ctrlBusy !== null}
          onClick={() => void invokeCancel()}
        >
          <FaTimes aria-hidden="true" />{" "}
          {ctrlBusy === "cancel" ? t("taskCancellingBtn") : t("commonCancel")}
        </ActionButton>
      </>
    );
  }

  return <>{idleNode}</>;
}
