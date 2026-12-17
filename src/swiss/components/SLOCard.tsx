import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { Loader2, Plus, RotateCcw, Save, X } from "lucide-react";
import { applySLO, previewSLO, readSLO } from "@inferences/slo-plan";
import { DiffView } from "./DiffView";
import { type ObjectResult, type SLOBound, type SLOConfig, type SLOMetric, type SLOSection } from "@swiss/lib/api";
import { Badge } from "@swiss/components/ui/badge";
import { Button } from "@swiss/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@swiss/components/ui/card";
import { Dialog } from "@swiss/components/ui/dialog";
import { HoverHint } from "@swiss/components/ui/hint";
import { FieldInput, FieldSelect, FloatingField, FormSection, Switch } from "@modelsphere/ui";
import { messageOf, useToast } from "@swiss/components/ui/toast";
import { ErrorState, Loading } from "@swiss/components/States";
import type { ServicePolicySLO } from "@inferences/extensions/types";
import { useT } from "@inferences/i18n";

const TYPES = ["avg", "p50", "p80", "p90", "p95", "p99"];

export function useSLOForm({ namespace, release, onSaved, sloPolicy, waiting }: SLOTarget & {
  onSaved?: () => void;
  sloPolicy?: ServicePolicySLO;
  waiting?: boolean;
}) {
  const qc = useQueryClient();
  const t = useT();
  const toast = useToast();
  const inherited = !!sloPolicy?.inherited;
  const query = useQuery({
    queryKey: ["slo-plan", namespace, release],
    queryFn: () => readSLO(namespace, release),
    enabled: !waiting && !inherited, retry: false, gcTime: 0, refetchOnWindowFocus: false, refetchOnReconnect: false,
  });
  const data = inherited ? sloPolicy?.config : query.data?.config;
  const stored = useMemo(() => data && draftOf(data), [data]);
  const [draft, setForm] = useState<Draft | null>(null);
  const form = inherited ? stored : draft ?? stored;
  const preview = useMutation({
    mutationFn: ({ reset }: { reset: boolean }) =>
      previewSLO(query.data!, reset ? null : editOf(form!)),
    onError: error => toast.error(messageOf(error)),
  });
  const apply = useMutation({
    mutationFn: () => applySLO(preview.data!),
    onSuccess: async () => {
      const { reset } = preview.data!;
      preview.reset();
      setForm(null);
      void followWrite(qc, namespace, release);
      for (const key of ["status", "revisions", "releasePlan", "release-plan", "runs", "deployments", "slo"])
        void qc.invalidateQueries({ queryKey: [key] });
      await query.refetch();
      toast.success(t("slo.applied"));
      if (!reset) onSaved?.();
    },
    onError: error => toast.error(messageOf(error)),
  });
  const busy = preview.isPending || apply.isPending || query.isFetching;
  return { slo: { data, error: query.error }, form, setForm, preview, apply, busy,
    changed: JSON.stringify(form) !== JSON.stringify(stored) };
}

type SLOForm = ReturnType<typeof useSLOForm>;

const FOLLOW_MS = [0, 1000, 2000, 3000, 4000];

// The cluster resources panel reads the LLMSLORequirement itself, and its 15s
// poll is too slow to show an edit. Refetch now, and keep refetching for a few
// seconds until the spec moves: the first read can still land before it does.
async function followWrite(qc: QueryClient, namespace: string, release: string) {
  const queryKey = ["objects", namespace, release];
  const spec = () =>
    JSON.stringify(
      qc.getQueryData<{ objects?: ObjectResult[] }>(queryKey)?.objects?.find((o) => o.ref.kind === "LLMSLORequirement")?.live
        ?.spec,
    );
  const before = spec();
  // Anything not on screen just refetches when it next mounts.
  await qc.invalidateQueries({ queryKey, refetchType: "none" });
  for (const ms of FOLLOW_MS) {
    if (ms) await new Promise((r) => setTimeout(r, ms));
    if (!qc.getQueryCache().find({ queryKey, type: "active" })) return;
    await qc.refetchQueries({ queryKey, type: "active" });
    if (spec() !== before) return;
  }
}

export function SLOCard({ f, canEdit, sloPolicy }: {
  f: SLOForm;
  canEdit: boolean;
  sloPolicy?: ServicePolicySLO;
}) {
  const t = useT();
  const { slo, form } = f;
  if (!form) return slo.error ? <ErrorState what="SLO" error={slo.error} /> : <Loading what="SLO" />;

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-x-4 gap-y-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <HoverHint text={t("slo.hint")}>
            <CardTitle className="text-base">SLO</CardTitle>
          </HoverHint>
          <SLOBadges f={f} canEdit={canEdit} />
        </div>
      </CardHeader>

      <CardContent className="divide-y pt-0">
        {sloPolicy?.inherited && sloPolicy.source?.namespace && sloPolicy.source?.name && (
          <p className="py-3 text-sm text-muted-foreground">
            {t("slo.inherited", { source: `${sloPolicy.source.namespace}/${sloPolicy.source.name}` })}
          </p>
        )}
        <SLOFields f={f} canEdit={canEdit} />
      </CardContent>
    </Card>
  );
}

export interface SLOTarget {
  namespace: string;
  release: string;
}

// The same form as SLOCard, as a popup: editing the SLO is an action on the
// release, not a section of its page. Save closes it; Reset keeps it open so
// the defaults it put back can be read.
export function SLODialog({
  target,
  canEdit,
  onClose,
}: {
  target: SLOTarget | null;
  canEdit: boolean;
  onClose: () => void;
}) {
  if (!target) return null;
  return <SLODialogBody key={`${target.namespace}/${target.release}`} {...target} canEdit={canEdit} onClose={onClose} />;
}

function SLODialogBody({
  namespace,
  release,
  canEdit,
  onClose,
}: SLOTarget & { canEdit: boolean; onClose: () => void }) {
  const t = useT();
  const f = useSLOForm({ namespace, release, onSaved: onClose });
  const { slo, form } = f;
  const ready = !!form;

  return (
    <Dialog
      open
      onClose={onClose}
      size="md"
      title={
        <HoverHint text={t("slo.hint")}>
          <span>{t("actions.slo")}</span>
        </HoverHint>
      }
      subtitle={
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="font-medium text-foreground">{release}</span>
          <Badge variant="outline">{namespace}</Badge>
          {ready && <SLOBadges f={f} canEdit={canEdit} />}
        </div>
      }
      footer={<SLOActions f={f} canEdit={canEdit} onClose={onClose} />}
    >
      {!form ? (
        slo.error ? <ErrorState what="SLO" error={slo.error} /> : <Loading what="SLO" />
      ) : (
        <div className="-my-3 divide-y">
          <SLOFields f={f} canEdit={canEdit} />
        </div>
      )}
    </Dialog>
  );
}

function SLOBadges({ f, canEdit }: { f: SLOForm; canEdit: boolean }) {
  const t = useT();
  const data = f.slo.data;
  if (!data) return null;
  return (
    <>
      {!data.found && <Badge variant="warning">{t("slo.unregistered")}</Badge>}
      {data.found && !canEdit && <Badge variant="muted">{t("slo.readOnly")}</Badge>}
      {data.found && f.form?.highPriority && <Badge variant="success">{t("slo.highPriority")}</Badge>}
    </>
  );
}

export function SLOActions({ f, canEdit, onClose }: {
  f: SLOForm;
  canEdit: boolean;
  onClose: () => void;
}) {
  const t = useT();
  const editable = canEdit && !!f.form;
  return (
    <div className="flex w-full flex-wrap items-center justify-end gap-2">
      {editable && f.preview.data ? (
        <>
          <Button variant="outline" disabled={f.busy} onClick={() => f.preview.reset()}>{t("slo.back")}</Button>
          <Button disabled={f.busy} onClick={() => f.apply.mutate()}>{t("slo.apply")}</Button>
        </>
      ) : (
        <>
          {editable && <ResetButton f={f} />}
          <Button variant="outline" disabled={f.apply.isPending} onClick={onClose}>
            {t(editable ? "slo.cancel" : "slo.close")}
          </Button>
          {editable && <SaveButton f={f} />}
        </>
      )}
    </div>
  );
}

function ResetButton({ f }: { f: SLOForm }) {
  const t = useT();
  return (
    <Button
      variant="outline"
      className="mr-auto"
      onClick={() => f.preview.mutate({ reset: true })}
      disabled={f.busy || !f.slo.data?.found}
      title={t("slo.resetHint")}
    >
      {f.preview.isPending && f.preview.variables?.reset ? (
        <>
          <Loader2 className="size-4 animate-spin" /> {t("slo.preparing")}
        </>
      ) : (
        <>
          <RotateCcw className="size-4" /> {t("slo.reset")}
        </>
      )}
    </Button>
  );
}

function SaveButton({ f }: { f: SLOForm }) {
  const t = useT();
  return (
    <Button
      onClick={() => f.preview.mutate({ reset: false })}
      disabled={f.busy || !f.slo.data?.found || !f.changed || !f.form || !canSave(f.form)}
    >
      {f.preview.isPending && !f.preview.variables?.reset ? (
        <>
          <Loader2 className="size-4 animate-spin" /> {t("slo.preparing")}
        </>
      ) : (
        <>
          <Save className="size-4" /> {t("slo.preview")}
        </>
      )}
    </Button>
  );
}

function SLOFields({ f, canEdit }: { f: SLOForm; canEdit: boolean }) {
  const form = f.form!;
  const setForm = f.setForm;
  const found = !!f.slo.data?.found;
  const editable = canEdit && found && !f.busy;
  const t = useT();
  const review = f.preview.data;
  if (review && canEdit) return (
    <div className="space-y-3 py-3">
      <p className="text-sm font-medium">{t(review.reset ? "slo.reset" : "slo.preview")} · {t("slo.revision", { revision: review.diff.revision })}</p>
      <DiffView output={review.diff.output} />
    </div>
  );

  return (
    <>
      {!found && (
        <p className="pb-4 text-sm text-muted-foreground">
          {t("disabled.sloOff")}
        </p>
      )}

      <div className="space-y-4">
        <FloatingField layout="inline" label={t("slo.highPriority")} hint={t("slo.priorityHint")}>
          <Switch
            aria-label={t("slo.highPriority")}
            checked={form.highPriority}
            disabled={!editable}
            onCheckedChange={(highPriority) => setForm({ ...form, highPriority })}
          />
        </FloatingField>
        <div className="flex flex-wrap gap-3">
          <div className="min-w-0" style={{ flex: "1 1 8rem" }}>
            <FloatingField label={t("slo.boundType")} hint={t("slo.boundsHint")}>
              <FieldSelect
                value={form.minType}
                disabled={!editable}
                options={[
                  { value: "replica", label: t("slo.replica") },
                  { value: "pdengine", label: t("slo.pdengine") },
                  { value: "concurrency", label: t("slo.concurrency") },
                ]}
                onValueChange={(minType) => setForm({ ...form, minType })}
              />
            </FloatingField>
          </div>
          <div className="grid min-w-0 grid-cols-2 gap-3" style={{ flex: "2 1 15rem" }}>
            <FloatingField label={t("slo.minimum")}>
              <FieldInput
                aria-label={t("slo.minimum")}
                value={form.minValue}
                disabled={!editable}
                inputMode="numeric"
                onChange={(e) => setForm({ ...form, minValue: e.target.value })}
              />
            </FloatingField>
            <FloatingField label={t(form.minType === "concurrency" ? "slo.maxReplicas" : "slo.maximum")} hint={t("slo.maximumHint")}>
              <FieldInput
                aria-label={t(form.minType === "concurrency" ? "slo.maxReplicas" : "slo.maximum")}
                value={form.maxValue}
                disabled={!editable}
                inputMode="numeric"
                onChange={(e) => setForm({ ...form, maxValue: e.target.value })}
              />
            </FloatingField>
          </div>
        </div>
        <Metrics label="TTFT" rows={form.ttft} disabled={!editable} onChange={(ttft) => setForm({ ...form, ttft })} />
        <Metrics label="OTPS" rows={form.otps} disabled={!editable} onChange={(otps) => setForm({ ...form, otps })} />
      </div>
    </>
  );
}

interface MetricRow {
  type: string;
  threshold: string;
}

interface Draft {
  highPriority: boolean;
  minType: string;
  minValue: string;
  maxValue: string;
  ttft: MetricRow[];
  otps: MetricRow[];
}

export function draftOf(data: SLOConfig): Draft {
  return {
    highPriority: data.highPriority ?? (data.priority ?? 0) >= 10,
    minType: data.minimumDeployment?.type || "replica",
    minValue: data.minimumDeployment ? String(data.minimumDeployment.value) : "1",
    maxValue: data.maximumDeployment ? String(data.maximumDeployment.value) : "",
    ttft: rowsOf(data.ttft),
    otps: rowsOf(data.otps),
  };
}

function rowsOf(section?: SLOSection): MetricRow[] {
  const metrics = section?.default?.metrics;
  if (!metrics?.length) return [];
  return metrics.map((m) => ({ type: m.type, threshold: String(m.threshold) }));
}

export function editOf(form: Draft) {
  const body: {
    highPriority?: boolean;
    minimumDeployment?: SLOBound;
    maximumDeployment?: SLOBound;
    ttft?: SLOSection;
    otps?: SLOSection;
  } = {};
  body.highPriority = form.highPriority;
  const min = intOf(form.minValue);
  if (min != null) body.minimumDeployment = { type: form.minType, value: min };
  const max = intOf(form.maxValue);
  // The ceiling uses the floor's type. A concurrency floor still caps replicas.
  if (max != null) body.maximumDeployment = { type: form.minType === "concurrency" ? "replica" : form.minType, value: max };
  const ttft = metricsOf(form.ttft);
  const otps = metricsOf(form.otps);
  if (ttft) body.ttft = { default: { metrics: ttft } };
  if (otps) body.otps = { default: { metrics: otps } };
  return body;
}

function metricsOf(rows: MetricRow[]): SLOMetric[] | undefined {
  const metrics = rows
    .filter((r) => r.threshold.trim() !== "")
    .map((r) => ({ type: r.type, threshold: Number(r.threshold) }));
  return metrics.length ? metrics : undefined;
}

function intOf(raw: string): number | null {
  return intIn(raw, 1, Number.POSITIVE_INFINITY);
}

function intIn(raw: string, lo: number, hi: number): number | null {
  if (raw.trim() === "") return null;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < lo || n > hi) return null;
  return n;
}

function canSave(form: Draft): boolean {
  if (form.minValue.trim() !== "" && intOf(form.minValue) == null) return false;
  if (form.maxValue.trim() !== "" && intOf(form.maxValue) == null) return false;
  if (form.minType !== "concurrency" && form.minValue && form.maxValue && Number(form.maxValue) < Number(form.minValue)) return false;
  const rows = [...form.ttft, ...form.otps];
  return rows.every((r) => r.threshold.trim() === "" || (TYPES.includes(r.type) && Number(r.threshold) >= 0));
}

function Metrics({ label, rows, disabled, onChange }: {
  label: "TTFT" | "OTPS";
  rows: MetricRow[];
  disabled: boolean;
  onChange: (rows: MetricRow[]) => void;
}) {
  const t = useT();
  const thresholdLabel = t(label === "TTFT" ? "slo.latencyLimit" : "slo.throughputLimit");
  const update = (index: number, patch: Partial<MetricRow>) =>
    onChange(rows.map((row, i) => i === index ? { ...row, ...patch } : row));
  return (
    <FormSection title={label} summary={t(label === "TTFT" ? "slo.ttft" : "slo.otps")}>
      {rows.map((row, i) => (
        <div key={i} className="flex items-center gap-2">
          <div className="grid min-w-0 flex-1 grid-cols-2 gap-3">
            <FloatingField label={t("slo.statistic")}>
              <FieldSelect
                value={row.type}
                disabled={disabled}
                options={TYPES.map(value => ({ value, label: value === "avg" ? t("slo.average") : value.toUpperCase() }))}
                onValueChange={(type) => update(i, { type })}
              />
            </FloatingField>
            <FloatingField label={thresholdLabel}>
              <FieldInput
                value={row.threshold}
                disabled={disabled}
                inputMode="decimal"
                aria-label={`${label} ${thresholdLabel}`}
                onChange={(event) => update(i, { threshold: event.target.value })}
              />
            </FloatingField>
          </div>
          {!disabled && (
            <Button
              variant="ghost"
              size="sm"
              className="size-8 shrink-0 px-0 text-muted-foreground hover:text-foreground"
              aria-label={t("slo.removeMetric", { label, index: i + 1 })}
              onClick={() => onChange(rows.filter((_, j) => j !== i))}
            >
              <X className="size-4" />
            </Button>
          )}
        </div>
      ))}
      {(!rows.length || !disabled) && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          {!rows.length && <span className="text-sm text-muted-foreground">{t("slo.defaults")}</span>}
          {!disabled && (
            <Button
              variant="ghost"
              size="sm"
              className="ml-auto"
              aria-label={t("slo.addNamedMetric", { label })}
              onClick={() => onChange([...rows, { type: "p80", threshold: "" }])}
            >
              <Plus className="size-3.5" />
              {t("slo.addMetric")}
            </Button>
          )}
        </div>
      )}
    </FormSection>
  );
}
