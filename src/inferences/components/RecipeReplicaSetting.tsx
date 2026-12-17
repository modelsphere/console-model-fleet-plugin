import { useId } from "react";
import { FloatingField, Label, Switch } from "@modelsphere/ui";
import type { Form } from "@swiss/components/DeploySettings";
import { replicaBounds } from "../../replicaBounds";
import { useT } from "../i18n";

function ReplicaInput({ label, rangeLabel, value, placeholder, onChange }: {
  label: string;
  rangeLabel?: string;
  value: string;
  placeholder: string;
  onChange: (value: string) => void;
}) {
  const id = useId();
  return (
    <div className="flex min-w-0 items-center gap-2">
      {rangeLabel && <Label htmlFor={id} className="shrink-0 text-xs font-normal text-muted-foreground">{rangeLabel}</Label>}
      <input
        id={id}
        type="number"
        aria-label={label}
        min={1}
        step={1}
        value={value}
        placeholder={placeholder}
        className="h-5 w-full min-w-0 border-0 bg-transparent p-0 text-sm font-normal leading-5 shadow-none outline-none"
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  );
}

// QuickCreate's RecipeSetting and split input, with replica values instead of GPU counts.
export function RecipeReplicaSetting({ form, defaults, disabledReason, onChange }: {
  form: Form;
  defaults: Record<string, unknown>;
  disabledReason?: string;
  onChange: (patch: Partial<Form>) => void;
}) {
  const id = useId();
  const t = useT();
  const bounds = replicaBounds(defaults);
  const title = form.scaler ? t("deploy.fields.replicas") : t("wizard.scale.fixedCount");
  const toggle = t("wizard.scale.enable");
  return (
    <FloatingField label={title} hint={disabledReason || t("deploy.fields.scalerHint")} value={title}>
      <div className="fleet-replica-field">
        <div className="fleet-replica-switch">
          <Label htmlFor={id} className="text-xs font-normal text-muted-foreground">{toggle}</Label>
          <Switch
            id={id}
            size="sm"
            aria-label={toggle}
            checked={form.scaler}
            disabled={!!disabledReason}
            onCheckedChange={(scaler) => onChange({ scaler })}
          />
        </div>
        <div className="fleet-replica-values" data-scaling={form.scaler}>
          <ReplicaInput
            label={form.scaler ? t("deploy.fields.scalerMin") : title}
            rangeLabel={form.scaler ? t("wizard.scale.minLabel") : undefined}
            value={form.scaler ? form.scalerMin : form.replicaCount}
            placeholder={String((form.scaler ? bounds.min : defaults.replicaCount) ?? 1)}
            onChange={(value) => onChange(form.scaler ? { scalerMin: value } : { replicaCount: value })}
          />
          <div className="min-w-0 overflow-hidden">
            {form.scaler && (
              <div className="border-l border-border pl-3">
                <ReplicaInput
                  label={t("deploy.fields.scalerMax")}
                  rangeLabel={t("wizard.scale.maxLabel")}
                  value={form.scalerMax}
                  placeholder={String(bounds.max ?? t("catalog.default"))}
                  onChange={(scalerMax) => onChange({ scalerMax })}
                />
              </div>
            )}
          </div>
        </div>
      </div>
    </FloatingField>
  );
}
