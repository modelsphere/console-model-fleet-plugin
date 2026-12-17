import { useState } from "react";
import type { RowAction } from "@modelsphere/ui";
import { Power, Trash2 } from "lucide-react";
import type { Fleet, FleetApi } from "./api";
import { FleetDeletionDialog } from "./FleetDeletionDialog";
import { FleetShutdownDialog } from "./FleetShutdownDialog";
import { FleetStartupDialog } from "./FleetStartupDialog";
import { fleetOperationActive } from "./useFleetOperation";

export interface FleetActionAccess {
  shutdownApi?: FleetApi;
  canShutdown?: boolean;
  canDelete?: boolean;
  shutdownUnavailable?: boolean;
}

export function currentCondition(fleet: Fleet, type: string) {
  return fleet.status?.conditions?.find((condition) =>
    condition.type === type && (condition.observedGeneration ?? fleet.status?.observedGeneration) === fleet.metadata.generation,
  );
}

export function gatewayWithdrawn(fleet: Fleet) {
  const gateway = currentCondition(fleet, "GatewaySynced");
  return gateway?.status === "True" && gateway.reason === "AllMembersDisabled";
}

export function useFleetActions(
  fleets: Fleet[],
  { shutdownApi, canShutdown = false, canDelete = false, shutdownUnavailable }: FleetActionAccess,
  onRefresh?: () => void,
) {
  const [powerAction, setPowerAction] = useState<{ action: "shutdown" | "startup" | "deletion"; fleet: Fleet } | null>(null);
  const powerFleet = powerAction && (fleets.find(({ metadata }) => metadata.uid === powerAction.fleet.metadata.uid) ?? powerAction.fleet);

  const actionsFor = (fleet: Fleet): RowAction<Fleet>[] => {
    if (!shutdownApi) return [];
    const powerInProgress = [fleet.startup, fleet.shutdown].some((op) => op && fleetOperationActive(op));
    const allowNewDeletion = canDelete && !powerInProgress && !!fleet.creation?.request.members.length;
    const deletion: RowAction<Fleet>[] = fleet.deletion || allowNewDeletion ? [{
      key: "deletion", label: fleet.deletion ? (fleet.deletion.phase === "blocked" ? "删除受阻" : "查看删除进度") : "删除",
      icon: <Trash2 className="fleet:size-3.5" aria-hidden />, danger: true,
      onClick: () => setPowerAction({ action: "deletion", fleet }),
    }] : [];
    if (fleet.deletion) return deletion;
    const powerActions = (): RowAction<Fleet>[] => {
      const startupPhase = fleet.startup?.phase;
      const phase = startupPhase === "completed" ? undefined : fleet.shutdown?.phase;
      const managed = !!fleet.creation?.request.members.length;
      const canSubmit = canShutdown && managed;
      const canStart = canSubmit && !shutdownUnavailable && fleet.startupAvailable === true;
      if (startupPhase && startupPhase !== "completed" || phase === "completed" && canStart) {
        return [{
          key: "startup",
          label: startupPhase === "blocked" ? (canStart ? "继续开机" : "查看失败原因") : startupPhase ? "查看开机进度" : "开机",
          icon: <Power className="fleet:size-3.5" aria-hidden />,
          onClick: () => setPowerAction({ action: "startup", fleet }),
        }];
      }
      if (phase === "completed") return [];
      if (!phase && !canSubmit && !(shutdownUnavailable && managed)) return [];
      const canContinue = canSubmit && !shutdownUnavailable && (phase === "blocked" || !phase && gatewayWithdrawn(fleet));
      return [{
        key: "shutdown",
        label: canContinue ? "继续关机" : phase === "blocked" ? "查看失败原因" : phase ? "查看关机进度" : canSubmit ? "关机" : "关机不可用",
        icon: <Power className="fleet:size-3.5" aria-hidden />,
        danger: canSubmit && (!phase || canContinue),
        onClick: () => setPowerAction({ action: "shutdown", fleet }),
      }];
    };
    return [...powerActions(), ...deletion];
  };

  const dialogs = (
    <>
      {shutdownApi && powerFleet && powerAction?.action === "deletion" && (
        <FleetDeletionDialog key={powerFleet.metadata.uid} fleet={powerFleet} api={shutdownApi}
          canDelete={canDelete} onClose={() => setPowerAction(null)} onRefresh={onRefresh} />
      )}
      {shutdownApi && powerFleet && powerAction?.action === "shutdown" && (
        <FleetShutdownDialog key={powerFleet.metadata.uid} fleet={powerFleet} api={shutdownApi}
          canShutdown={canShutdown && !!powerFleet.creation?.request.members.length}
          shutdownUnavailable={shutdownUnavailable}
          onClose={() => setPowerAction(null)} onRefresh={onRefresh} />
      )}
      {shutdownApi && powerFleet && powerAction?.action === "startup" && (
        <FleetStartupDialog key={powerFleet.metadata.uid} fleet={powerFleet} api={shutdownApi}
          canStart={canShutdown && !!powerFleet.creation?.request.members.length && !shutdownUnavailable && powerFleet.startupAvailable === true}
          onClose={() => setPowerAction(null)} onRefresh={onRefresh} />
      )}
    </>
  );
  return { actionsFor, dialogs };
}
