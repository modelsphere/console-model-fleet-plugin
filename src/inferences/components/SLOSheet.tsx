import { Alert, AlertDescription, Sheet, SheetBody, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle, Spinner } from "@modelsphere/ui";
import { Info } from "lucide-react";
import { SLOActions, SLOCard, useSLOForm } from "@swiss/components/SLOCard";
import type { ServicePolicySLO } from "@inferences/extensions/types";
import { useT } from "@inferences/i18n";

export interface SLOTarget {
  namespace: string;
  release: string;
}

// The cluster resources tab shows the stored SLO; editing it is an action, so
// the form opens here from the header rather than as a tab of its own.
interface SLOSheetProps {
  target: SLOTarget | null;
  canEdit: boolean;
  sloPolicy?: ServicePolicySLO;
  setup?: boolean;
  waiting?: boolean;
  onClose: () => void;
}

export function SLOSheet({ target, ...props }: SLOSheetProps) {
  if (!target) return null;
  return <SLOSheetContent key={`${target.namespace}/${target.release}`} {...props} target={target} />;
}

function SLOSheetContent({ target, canEdit, sloPolicy, setup, waiting, onClose }: SLOSheetProps & { target: SLOTarget }) {
  const t = useT();
  const f = useSLOForm({ ...target, onSaved: setup ? onClose : undefined, sloPolicy, waiting });
  const editable = canEdit && sloPolicy?.canEdit !== false && !sloPolicy?.inherited;
  return (
    <Sheet open onOpenChange={(o) => !o && onClose()} dismissible>
      <SheetContent size="md" className="gap-0">
        <SheetHeader className="border-b px-5 py-3.5">
          <SheetTitle>{t("slo.title", { release: target.release })}</SheetTitle>
          <SheetDescription>{t("slo.description")}</SheetDescription>
        </SheetHeader>
        <SheetBody className="min-h-0 flex-1 overflow-auto bg-surface-page px-5 py-4">
          {setup && (
            <Alert variant="warning" className="mb-4">
              <Info />
              <AlertDescription>{t("slo.setup", { release: target.release })}</AlertDescription>
            </Alert>
          )}
          {waiting ? (
            <div className="flex justify-center py-10">
              <Spinner size="lg" text={t("slo.waiting")} />
            </div>
          ) : (
            <SLOCard f={f} canEdit={editable} sloPolicy={sloPolicy} />
          )}
        </SheetBody>
        {!waiting && (
          <SheetFooter>
            <SLOActions f={f} canEdit={editable} onClose={onClose} />
          </SheetFooter>
        )}
      </SheetContent>
    </Sheet>
  );
}
