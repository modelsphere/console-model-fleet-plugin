import { Cpu } from "lucide-react";
import { RecipeReplicaSetting } from "./RecipeReplicaSetting";
import { clearReplicaBounds, countRange, replicaBounds, replicaSpec, usesDefaultCeiling } from "../../replicaBounds";
import { COMMON_MEMBER_FORM_FIELDS, validateMemberCapabilities } from "../../memberConfig";
import { DEFAULT_MODEL_LABEL_PREFIX, normalizeModelPath, withModelLabelNodeAffinity } from "../../modelStore";
import { MemberRuntimeDiagram } from "../../MemberRuntimeDiagram";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  CodeBlock,
  FieldSelect,
  FloatingField,
  FormSection,
  SectionCard,
  Spinner,
  Switch,
  useCopy,
} from "@modelsphere/ui";
import type {
  DraftMemberConfigEditorProps,
  MemberConfigDraft,
  InferenceMemberConfigContext,
  InferenceMemberConfigEditorProps,
  InferenceMemberConfigSaveResult,
} from "../../memberConfigTypes";
import type {
  ApplyWith,
  ClusterInfo,
  DiffResult,
  ModelResponse,
  Plan,
  PlanRequest,
  SiteProfile,
  Variant,
} from "@swiss/lib/api";
import {
  imageOf,
  reseed,
  switchDefaults,
  type Form,
} from "@swiss/components/DeploySettings";
import { inputRows, inputsAnswered } from "@swiss/lib/inputs";
import { cacheCard } from "@swiss/lib/cache";
import { installMethod, llmsvcBlock } from "@swiss/lib/applyWith";
import { planPdInfo } from "@swiss/lib/pdRoles";
import { affinityInvalid, affinityRules } from "@swiss/lib/affinity";
import { helmResources } from "@swiss/lib/resources";
import { vendorResources } from "@swiss/lib/gpu";
import { useT } from "../i18n";
import { EMPTY, formFromPlan, planRequest } from "../deployment-settings";
import {
  configuredSharedKvInfo,
  WIZARD_STEPS,
  effectiveWizardValues,
  getValuePath,
  type WizardStep,
} from "../inference-wizard-lib";
import { clusterTaints } from "../deploy-lib";
import {
  memberCardCounts,
  memberFormForCards,
  memberLockedRequest,
  memberRecipeMatches,
  memberReplicaBudget,
  type MemberReplicaBudget,
  memberTopologyValues,
  validateMemberPlan,
} from "../member-config";
import { parseValues, readYaml, valuesYaml } from "../override-yaml";
import {
  mergeValues,
  planValues,
  recoverySettings,
  withRecovery,
} from "../recovery";
import { withAdaptiveConcurrency } from "../adaptive-concurrency";
import {
  AffinityRules,
  ResourceRows,
  RouteExtras,
  Tolerations,
} from "./DeployForm";
import {
  WizardCacheStep,
  WizardDetailColumn,
  WizardOperationsStep,
  WizardRecipeColumn,
  WizardRuntimeStep,
  WizardScaleStep,
  WizardYamlWorkspace,
} from "./InferenceWizardSteps";
import { customYaml, syncMemberYaml } from "../member-yaml";
import { useMemberHelmValues } from "./useMemberHelmValues";
import { OverrideYaml } from "./OverrideYaml";
import "./inference-wizard.css";

type Context = Omit<
  InferenceMemberConfigContext,
  "cluster" | "profile" | "model"
> & { cluster: ClusterInfo; profile?: SiteProfile; model: ModelResponse };
const SECTION_LABELS = {
  basics: "基础配置",
  runtime: "运行与资源",
  cache: "KV 缓存加速",
  scale: "弹性与 SLO",
  operations: "访问与运行保障",
  review: "检查并保存",
};

function recipeResponse(
  payload: unknown,
  current: ModelResponse,
  recipeId: string,
  version: string,
): ModelResponse {
  if (!payload || typeof payload !== "object" || Array.isArray(payload))
    throw new Error("辅助服务未返回完整配方。");
  const value = payload as Record<string, unknown>;
  const variant = (value.variant ?? value) as Partial<Variant>;
  if (
    variant.id !== recipeId ||
    typeof variant.version !== "string" ||
    (version && variant.version !== version) ||
    !variant.values ||
    typeof variant.values !== "object" ||
    Array.isArray(variant.values) ||
    !variant.chart ||
    typeof variant.chart.name !== "string" ||
    typeof variant.chart.version !== "string" ||
    !variant.requires ||
    typeof variant.requires.gpus !== "number" ||
    typeof variant.engine !== "string" ||
    typeof variant.servedName !== "string"
  )
    throw new Error("辅助服务返回的配方内容或版本不完整。");
  if (
    value.model &&
    (typeof value.model !== "object" ||
      (value.model as { name?: unknown }).name !== current.model.name)
  )
    throw new Error("辅助服务返回了其他模型的配方。");
  return { ...current, variant: variant as Variant };
}

function withoutRecipeTopology(
  values: Record<string, unknown>,
  previous: Variant,
  next: Variant,
): Record<string, unknown> {
  const result = structuredClone(values);
  const owned = mergeValues(
    memberTopologyValues(previous),
    memberTopologyValues(next),
    { lws: { replicas: 1 } },
  );
  const remove = (
    target: Record<string, unknown>,
    paths: Record<string, unknown>,
  ) => {
    for (const [key, value] of Object.entries(paths)) {
      if (value && typeof value === "object" && !Array.isArray(value)) {
        const child = target[key];
        if (child && typeof child === "object" && !Array.isArray(child))
          remove(
            child as Record<string, unknown>,
            value as Record<string, unknown>,
          );
      } else delete target[key];
    }
  };
  remove(result, owned);
  return result;
}

export function DraftMemberConfigEditor(props: DraftMemberConfigEditorProps) {
  const identity = "draft-member";
  const initialRequest = useMemo(() => {
    const overrides = props.prefill?.node
      ? { nodeSelector: { "kubernetes.io/hostname": props.prefill.node } }
      : undefined;
    return {
      catalog: props.catalog,
      model: props.model,
      localPath: props.prefill?.localPath,
      overrides,
      node: props.prefill?.node,
      modelKey: props.prefill?.modelKey,
      labelPrefix: props.prefill?.labelPrefix,
    };
  }, [props.catalog, props.model, props.prefill?.localPath, props.prefill?.node, props.prefill?.modelKey, props.prefill?.labelPrefix]);
  const resolveModelLabel = useMemo(() => {
    if (props.resolveModelLabel) return props.resolveModelLabel;
    const modelKey = props.prefill?.modelKey;
    if (!modelKey) return undefined;
    const labelKey = `${props.prefill?.labelPrefix || DEFAULT_MODEL_LABEL_PREFIX}/${modelKey}`;
    const prefillPath = normalizeModelPath(props.prefill?.localPath);
    return (localPath: string) => {
      const currentPath = normalizeModelPath(localPath);
      if (prefillPath && currentPath && currentPath !== prefillPath) return undefined;
      return labelKey;
    };
  }, [props.resolveModelLabel, props.prefill?.modelKey, props.prefill?.labelPrefix, props.prefill?.localPath]);
  return <MemberConfigEditor inline workspaceHeader={props.workspaceHeader} toolbarActions={props.toolbarActions} localPathHelper={props.localPathHelper} resolveModelLabel={resolveModelLabel} memberId={props.groupId} release={identity} namespace="draft" serviceModelName={props.serviceModelName} gpuGroup={props.gpuGroup} initialSelection={props.draft?.selection || props.initialSelection} initialPlanRequest={initialRequest} initialPlan={{}} initialDiff={{}} adapter={props.adapter} draft={props.draft} onDraftChange={props.onDraftChange} onValidityChange={props.onValidityChange} onSelectionChange={props.onSelectionChange} onSave={() => {}} onCancel={() => {}} />;
}

export function MemberConfigEditor(props: InferenceMemberConfigEditorProps) {
  return (
    <MemberConfigEditorBody
      key={JSON.stringify([
        props.memberId,
        props.release,
        props.namespace,
        props.serviceModelName,
        props.gpuGroup.id,
      ])}
      {...props}
    />
  );
}

function useYamlFullscreen() {
  const editor = useRef<HTMLDivElement>(null);
  const [fullscreen, setFullscreen] = useState(false);

  useEffect(() => {
    const element = editor.current;
    if (!fullscreen || !element) return;
    const onChange = () => {
      if (document.fullscreenElement !== element) setFullscreen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setFullscreen(false);
    };
    document.addEventListener("fullscreenchange", onChange);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("fullscreenchange", onChange);
      document.removeEventListener("keydown", onKeyDown);
      if (document.fullscreenElement === element) void document.exitFullscreen();
    };
  }, [fullscreen]);

  function toggleFullscreen() {
    if (!fullscreen) {
      // The fixed layout also fills the window in hosts that deny native fullscreen.
      void editor.current?.requestFullscreen?.().catch(() => {});
    }
    setFullscreen(!fullscreen);
  }
  return { editor, fullscreen, toggleFullscreen, exitFullscreen: () => setFullscreen(false) };
}

function MemberConfigEditorBody(props: InferenceMemberConfigEditorProps) {
  const t = useT();
  const [context, setContext] = useState<Context>();
  const [entry, setEntry] = useState<ModelResponse>();
  const [selection, setSelection] = useState(() =>
    structuredClone(props.initialSelection),
  );
  // The rail tracks the edited card counts. Keep the original selection as
  // the YAML comparison baseline across remounts and common-setting syncs.
  const [initialCards] = useState(() => props.draft?.initialCards ?? {
    minCards: props.initialSelection.minCards, maxCards: props.initialSelection.maxCards,
  });
  const [form, setForm] = useState<Form>(() => structuredClone(EMPTY));
  const [step, setStep] = useState<WizardStep>("basics");
  const yamlModeId = useId();
  const [yamlMode, setYamlMode] = useState(false);
  const [yamlBuffer, setYamlBuffer] = useState<string>();
  const { editor, fullscreen, toggleFullscreen, exitFullscreen } = useYamlFullscreen();
  const { copy, copied, failed } = useCopy();
  const [versions, setVersions] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [recipeLoading, setRecipeLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [dirty, setDirty] = useState(false);
  const [plan, setPlan] = useState<Plan>();
  const [diff, setDiff] = useState<DiffResult>();
  const [method, setMethod] = useState<ApplyWith>("helm");
  const [recovery, setRecovery] = useState(() => recoverySettings());
  const lifecycle = useRef<AbortController | null>(null);
  const operation = useRef(0);
  const initialVariant = useRef<Variant | null>(null);
  const initialForm = useRef<Form | null>(null);
  const active = useRef(true);
  const dirtyCallback = useRef(props.onDirtyChange);
  dirtyCallback.current = props.onDirtyChange;
  const pinnedNode = context?.nodes.find((node) => node.Name === props.initialPlanRequest.node);
  const isDraftMode = props.namespace === "draft" && props.release === "draft-member";
  const displayDefaultId = isDraftMode ? "" : props.release;
  const effectiveGroup = useMemo(() => pinnedNode ? { ...props.gpuGroup, cardsByNode: [pinnedNode.GPUs], freeByNode: pinnedNode.gpusFree === undefined ? undefined : [pinnedNode.gpusFree], freeCards: pinnedNode.gpusFree } : props.gpuGroup, [props.gpuGroup, pinnedNode]);

  useEffect(() => {
    active.current = true;
    const controller = new AbortController();
    lifecycle.current = controller;
    const load = async () => {
      const loaded = (await props.adapter.loadContext(
        controller.signal,
      )) as Context;
      if (
        !loaded.model?.variant?.values ||
        !loaded.model.model?.variants ||
        !loaded.nodes ||
        !loaded.cluster
      )
        throw new Error("成员辅助服务未返回完整的模型、集群与节点配置。");
      const catalog = String(
        props.initialPlanRequest.catalog ||
          loaded.cluster.catalogs?.find((item) => item.default)?.name ||
          loaded.cluster.catalogs?.[0]?.name ||
          "",
      );
      let model = loaded.model;
      if (
        model.variant.id !== selection.recipeId ||
        (selection.recipeVersion &&
          model.variant.version !== selection.recipeVersion)
      ) {
        const bundled = model.model.variants.find(
          (item) =>
            item.id === selection.recipeId &&
            (!selection.recipeVersion ||
              item.version === selection.recipeVersion),
        );
        if (bundled && Object.hasOwn(bundled, "values"))
          model = recipeResponse(
            bundled,
            model,
            selection.recipeId,
            selection.recipeVersion || "",
          );
        else {
          if (!props.adapter.loadRecipeVersion)
            throw new Error("成员辅助服务无法加载所选配方版本。");
          model = recipeResponse(
            await props.adapter.loadRecipeVersion(
              catalog,
              model.model.name,
              selection.recipeId,
              selection.recipeVersion || "",
              controller.signal,
            ),
            model,
            selection.recipeId,
            selection.recipeVersion || "",
          );
        }
      }
      if (
        !model.variant?.values ||
        model.variant.id !== selection.recipeId ||
        !memberRecipeMatches(model.variant, props.gpuGroup)
      )
        throw new Error("所选配方与 GPU 组不匹配。");
      if (controller.signal.aborted) return;
      const pinnedNode = String(props.initialPlanRequest.node || "");
      if (pinnedNode) {
        const node = loaded.nodes.find((item) => item.Name === pinnedNode);
        if (!node || !node.Ready || !node.Schedulable || node.GPUProduct !== props.gpuGroup.product || node.GPUs < model.variant.requires.gpus || (model.variant.requires.nodes || 1) > 1) throw new Error(`指定节点 ${pinnedNode} 不满足 ${props.gpuGroup.product} 所选配方的硬件与节点要求。`);
      }
      const initial = props.initialPlan as unknown as Plan;
      const profile = loaded.siteInputs
        ? ({ ...loaded.profile, inputs: loaded.siteInputs } as SiteProfile)
        : loaded.profile;
      const requestOverrides = mergeValues(
        props.initialPlanRequest.overrides as
          Record<string, unknown> | undefined,
        parseValues(String(props.initialPlanRequest.overridesYAML || "")),
      );
      const seedPlan = initial.layers
        ? structuredClone(initial)
        : ({
            release: { name: props.release, namespace: props.namespace },
            layers: {
              catalog: model.variant.values ?? {},
              form: mergeValues(
                profile?.extra,
                model.variant.values,
                requestOverrides,
              ),
              edit: parseValues(
                String(props.initialPlanRequest.editsYAML || ""),
              ),
            },
          } as unknown as Plan);
      let seed = formFromPlan(seedPlan, profile?.nodes?.gpus, model.variant);
      if (props.initialPlanRequest.editsYAML !== undefined)
        seed.edits = String(props.initialPlanRequest.editsYAML);
      seed = {
        ...seed,
        serviceId: props.release,
        namespace: props.namespace,
        modelRoute: true,
        gpuProducts: [props.gpuGroup.product],
        gpuResource: props.gpuGroup.resource || seed.gpuResource,
        localPath:
          String(props.initialPlanRequest.localPath || seed.localPath || loaded.defaultLocalPath || model.localPath || ""),
        pd: {
          prefill: { gpuProducts: [props.gpuGroup.product] },
          decode: { gpuProducts: [props.gpuGroup.product] },
        },
      };
      const values = mergeValues(
        model.variant.values ?? {},
        profile?.extra ?? {},
        initial.layers ? planValues(initial) : {},
      );
      const initialBudget = memberReplicaBudget(values, model.variant);
      seed = memberFormForCards(seed, initialCards.minCards, initialCards.maxCards, initialBudget);
      if (initialBudget.lws || planPdInfo({ form: values })?.enabled) {
        seed.scaler = false;
      } else if (initial.layers && getValuePath(values, "scaler.enabled") === true) {
        // Equal card counts can mean a fixed size, an explicit equal range or an omitted ceiling.
        const bounds = replicaBounds(values);
        seed.scaler = true;
        seed.scalerMin = String(bounds.min ?? seed.scalerMin);
        seed.scalerMax = String(bounds.max ?? "");
      }
      initialVariant.current = model.variant;
      initialForm.current = structuredClone(seed);
      setContext({ ...loaded, profile });
      setEntry(model);
      setForm(props.draft?.editorState ? structuredClone(props.draft.editorState.form) as unknown as Form : seed);
      setRecovery(props.draft?.editorState ? structuredClone(props.draft.editorState.recovery) as unknown as ReturnType<typeof recoverySettings> : recoverySettings(values));
      setMethod(
        props.draft?.applyWith || installMethod(undefined, loaded.cluster.llmservice, model.schema),
      );
      if (
        initial.hash &&
        initial.release?.name === props.release &&
        initial.release.namespace === props.namespace
      ) {
        setPlan(structuredClone(initial));
        if (
          props.initialDiff.planHash === initial.hash &&
          props.initialDiff.output
        )
          setDiff(structuredClone(props.initialDiff) as unknown as DiffResult);
      }
      setLoading(false);
    };
    void load().catch((failure: unknown) => {
      if (!controller.signal.aborted) {
        setError(failure instanceof Error ? failure.message : String(failure));
        setLoading(false);
      }
    });
    return () => {
      active.current = false;
      controller.abort();
      operation.current += 1;
    };
    // The keyed body owns one member's draft for the duration of this opening.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.adapter]);
  useEffect(() => {
    dirtyCallback.current?.(dirty);
  }, [dirty]);

  const catalog = String(
    props.initialPlanRequest.catalog ||
      context?.cluster.catalogs?.find((item) => item.default)?.name ||
      context?.cluster.catalogs?.[0]?.name ||
      "",
  );
  useEffect(() => {
    if (!entry || !props.adapter.listRecipeVersions) return;
    const controller = new AbortController();
    setVersions([]);
    void props.adapter
      .listRecipeVersions(
        catalog,
        entry.model.name,
        selection.recipeId,
        controller.signal,
      )
      .then((items) => {
        if (!controller.signal.aborted) setVersions(items);
      })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted)
          setError(
            failure instanceof Error ? failure.message : String(failure),
          );
      });
    return () => controller.abort();
  }, [props.adapter, catalog, entry?.model.name, selection.recipeId]);

  const variant = entry?.variant;
  const gpuSpecs = context?.profile?.nodes?.gpus;
  const routeOptions = context?.routeOptions;
  const inputs = useMemo(
    () =>
      inputRows(
        variant?.inputs,
        context?.profile,
        entry?.model.source.hf || "",
        entry?.model.name || "",
        variant?.values,
      ),
    [variant, context?.profile, entry],
  );
  const invalidate = () => {
    operation.current += 1;
    setDirty(true);
    setPlan(undefined);
    setDiff(undefined);
    setError("");
  };
  const change = (patch: Partial<Form>) => {
    invalidate();
    setForm((previous) => {
      const next = {
        ...previous,
        ...patch,
        serviceId: props.release,
        namespace: props.namespace,
        modelRoute: true,
        route: previous.route,
        gpuProducts: [props.gpuGroup.product],
        gpuResource: previous.gpuResource,
        pd: {
          prefill: { gpuProducts: [props.gpuGroup.product] },
          decode: { gpuProducts: [props.gpuGroup.product] },
        },
      };
      if (patch.scaler === true && !previous.scaler) next.scalerMin = previous.replicaCount || "1";
      if (patch.scaler === false && previous.scaler) next.replicaCount = previous.scalerMin || "1";
      if (
        ["scaler", "scalerMin", "scalerMax", "replicaCount"].some((key) =>
          Object.hasOwn(patch, key),
        )
      ) {
        const edits = readYaml(next.edits);
        if (edits.values) {
          delete edits.values.replicaCount;
          clearReplicaBounds(edits.values);
          const scaler = edits.values.scaler;
          if (scaler && typeof scaler === "object" && !Array.isArray(scaler)) {
            delete (scaler as Record<string, unknown>).enabled;
          }
          next.edits = valuesYaml(edits.values);
        }
      }
      if (patch.edits !== undefined) {
        const values = readYaml(patch.edits).values;
        if (values) {
          const bounds = replicaBounds(values);
          if (bounds.min != null) next.scalerMin = String(bounds.min);
          if (bounds.max != null) next.scalerMax = String(bounds.max);
          if (values.replicaCount !== undefined) next.replicaCount = String(values.replicaCount);
          const enabled = getValuePath(values, "scaler.enabled");
          if (typeof enabled === "boolean") next.scaler = enabled;
          const lwsReplicas = getValuePath(values, "lws.replicas");
          if (lwsReplicas !== undefined)
            next.replicaCount = String(lwsReplicas);
        }
      } else if (budget?.lws && patch.replicaCount !== undefined) {
        const values = readYaml(next.edits).values;
        if (values)
          next.edits = valuesYaml(
            mergeValues(values, {
              lws: { replicas: Number(patch.replicaCount) },
            }),
          );
      }
      // An explicit cache disable entered in YAML must not mask a later
      // change from the form (the form normally omits an inactive cache).
      if (patch.cache !== undefined && patch.edits === undefined) {
        const edits = readYaml(next.edits).values;
        if (edits?.cache && typeof edits.cache === "object" && !Array.isArray(edits.cache)) {
          delete (edits.cache as Record<string, unknown>).enabled;
          if (!Object.keys(edits.cache).length) delete edits.cache;
          next.edits = valuesYaml(edits);
        }
        if (edits && !patch.cache && initialForm.current?.cache) {
          next.edits = valuesYaml(mergeValues(edits, { cache: { enabled: false } }));
        }
      }
      return next;
    });
  };
  const parsed = readYaml(form.edits);
  const rawValues = mergeValues(
    variant?.values ?? {},
    context?.profile?.extra ?? {},
    {
      scaler: { enabled: form.scaler },
      ...(form.scaler && { sloRequirement: { enabled: true, extraSpec: replicaSpec(
        form.scalerMin ? Number(form.scalerMin) : undefined,
        form.scalerMax ? Number(form.scalerMax) : undefined,
      ) } }),
      ...(form.replicaCount && { replicaCount: Number(form.replicaCount) }),
    },
    parsed.values ?? {},
  );
  const budgetState = useMemo(() => {
    if (!variant) return {};
    let budget: MemberReplicaBudget | undefined;
    try {
      budget = memberReplicaBudget(rawValues, variant);
      return { budget, counts: memberCardCounts(rawValues, variant, effectiveGroup, budget) };
    } catch (failure) {
      return { budget, error: failure instanceof Error ? failure.message : String(failure) };
    }
  }, [JSON.stringify(rawValues), variant, effectiveGroup]);
  const { budget, counts } = budgetState;
  const defaultCeiling = usesDefaultCeiling(rawValues);
  const cards = counts ? countRange(counts.minCards, counts.maxCards, defaultCeiling) : "—";
  const replicas = counts ? countRange(counts.minReplicas, counts.maxReplicas, defaultCeiling) : "—";
  const pd = variant ? planPdInfo({ form: rawValues }, gpuSpecs) : undefined;
  const selectRecipe = async (recipeId: string, recipeVersion = "") => {
    if (!context || !entry) return;
    invalidate();
    const ticket = operation.current;
    setRecipeLoading(true);
    try {
      const bundled = context.model.model.variants.find(
        (item) => item.id === recipeId,
      ) as typeof variant;
      const next =
        recipeId === context.model.variant.id &&
        (!recipeVersion || recipeVersion === context.model.variant.version)
          ? context.model
          : bundled?.values &&
              (!recipeVersion || recipeVersion === bundled.version)
            ? { ...context.model, variant: bundled }
            : props.adapter.loadRecipeVersion
              ? recipeResponse(
                  await props.adapter.loadRecipeVersion(
                    catalog,
                    entry.model.name,
                    recipeId,
                    recipeVersion,
                    lifecycle.current?.signal,
                  ),
                  context.model,
                  recipeId,
                  recipeVersion,
                )
              : undefined;
      if (!active.current || ticket !== operation.current) return;
      if (
        !next?.variant?.values ||
        next.model.name !== context.model.model.name ||
        next.variant.id !== recipeId ||
        (recipeVersion && next.variant.version !== recipeVersion) ||
        !memberRecipeMatches(next.variant, effectiveGroup)
      )
        throw new Error("需要加载与模型、GPU 组匹配的完整配方。");
      const nextValues = mergeValues(
        next.variant.values,
        context.profile?.extra ?? {},
      );
      const nextBudget = memberReplicaBudget(nextValues, next.variant);
      const fixedOnly = nextBudget.lws || planPdInfo({ form: nextValues })?.enabled;
      const nextForm = reseed(
        { ...form },
        switchDefaults(undefined, variant?.values),
        switchDefaults(undefined, next.variant.values),
      );
      // A new recipe changes GPU cost, not the requested replica count.
      nextForm.scaler = form.scaler && !fixedOnly;
      if (fixedOnly && form.scaler) nextForm.replicaCount = form.scalerMin || "1";
      const edits = parseValues(form.edits);
      const cleaned = variant ? withoutRecipeTopology(edits, variant, next.variant) : edits;
      if (fixedOnly) {
        if (cleaned.scaler && typeof cleaned.scaler === "object") {
          delete (cleaned.scaler as Record<string, unknown>).enabled;
        }
        clearReplicaBounds(cleaned);
      }
      if (nextBudget.lws) {
        nextForm.edits = valuesYaml(mergeValues(cleaned, { lws: { replicas: Number(nextForm.replicaCount || 1) } }));
      } else {
        nextForm.edits = valuesYaml(cleaned);
      }
      setEntry(next);
      setForm(nextForm);
      setSelection((previous) => ({
        ...previous,
        recipeId,
        recipeVersion: recipeVersion || next.variant.version,
      }));
      setMethod(installMethod(method, context.cluster.llmservice, next.schema));
    } catch (failure) {
      if (active.current && ticket === operation.current)
        setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      if (active.current && ticket === operation.current)
        setRecipeLoading(false);
    }
  };
  const generate = (checkedForm: Form, settings = recovery): PlanRequest => {
    if (!context || !entry || !variant) throw new Error("成员配置尚未加载。");
    return withAdaptiveConcurrency(
      withRecovery(
        planRequest(
          checkedForm,
          {
            model: entry.model.name,
            variant: variant.id,
            version: selection.recipeVersion || variant.version,
            catalog,
            chartVersion:
              selection.recipeId === props.initialSelection.recipeId &&
              selection.recipeVersion === props.initialSelection.recipeVersion
                ? (props.initialPlanRequest.chartVersion as string | undefined)
                : undefined,
            gpuVendor: variant.requires.vendor,
            values: variant.values,
            inputs: variant.inputs,
            siteInputs: context.siteInputs,
            hf: entry.model.source.hf,
          },
          context.profile,
        ),
        settings,
      ),
      checkedForm,
      routeOptions,
    );
  };
  const requestFor = (checkedForm: Form): PlanRequest => {
    if (!context || !entry || !variant) throw new Error("成员配置尚未加载。");
    const generated = generate(checkedForm);
    let previousOverrides = mergeValues(
      props.initialPlanRequest.overrides as Record<string, unknown> | undefined,
      parseValues(String(props.initialPlanRequest.overridesYAML || "")),
    );
    if (
      initialVariant.current &&
      (variant.id !== initialVariant.current.id ||
        variant.version !== initialVariant.current.version)
    )
      previousOverrides = withoutRecipeTopology(
        previousOverrides,
        initialVariant.current,
        variant,
      );
    const { node: _node, modelKey: _modelKey, labelPrefix: _labelPrefix, ...initialRequest } = props.initialPlanRequest;
    delete previousOverrides.replicaCount;
    if (checkedForm.scaler || initialForm.current?.scaler) clearReplicaBounds(previousOverrides);
    else clearReplicaBounds({ scaler: previousOverrides.scaler });
    const autoModelLabelKey = props.resolveModelLabel?.(checkedForm.localPath || "")?.trim() || undefined;
    const baseValues = mergeValues(variant.values ?? {}, context.profile?.extra ?? {});
    let mergedOverrides = mergeValues(previousOverrides, generated.overrides);
    let generatedEditsYAML = generated.editsYAML;
    if (autoModelLabelKey) {
      mergedOverrides = withModelLabelNodeAffinity(mergedOverrides, autoModelLabelKey, "ready", { baseValues });
      if (generatedEditsYAML) {
        const parsedEdits = parseValues(generatedEditsYAML);
        const updatedEdits = withModelLabelNodeAffinity(parsedEdits, autoModelLabelKey, "ready", { existingOnly: true });
        if (JSON.stringify(updatedEdits) !== JSON.stringify(parsedEdits)) {
          generatedEditsYAML = valuesYaml(updatedEdits);
        }
      }
    }
    const locked = memberLockedRequest(
      {
        ...initialRequest,
        ...generated,
        editsYAML: generatedEditsYAML,
        overridesYAML: undefined,
        overrides: mergedOverrides,
      } as PlanRequest,
      { ...props, gpuGroup: effectiveGroup },
      variant,
      gpuSpecs,
    );
    const edits = parseValues(locked.editsYAML || "");
    const effective = mergeValues(variant.values, context.profile?.extra, locked.overrides, edits);
    const shared = configuredSharedKvInfo({ profile: context.profile, variant, preset: checkedForm.preset, edits });
    validateMemberCapabilities(effective, variant.chart, variant.engine, shared.backends);
    if (pinnedNode && (effective.nodeSelector as Record<string, unknown> | undefined)?.["kubernetes.io/hostname"] !== pinnedNode.Name) throw new Error("不能修改预填的指定节点，请返回资源选择重新配置。");
    return locked;
  };
  const previewValues = useMemo(() => {
    if (!context || !entry || !variant) return {};
    try {
      return requestFor(form).overrides ?? {};
    } catch {
      return {};
    }
  }, [form, context, entry, selection.recipeVersion, recovery, props.resolveModelLabel]);
  // Fetch the chart once per member/recipe, independently of keystrokes and
  // even when the saved YAML draft is incomplete. Overlay current values locally.
  const seed = initialForm.current;
  const initialRecovery = useMemo(() => recoverySettings(mergeValues(variant?.values, context?.profile?.extra)), [variant, context]);
  const defaultsRequest = useMemo(() => {
    if (!props.inline || loading || !seed || !entry || !variant || !context) return;
    const generated = generate(seed, initialRecovery);
    return { ...generated, overrides: {}, editsYAML: undefined };
  }, [props.inline, loading, seed, entry, variant, context, selection.recipeVersion, initialRecovery]);
  const helm = useMemberHelmValues(props.adapter.helmValues, defaultsRequest);
  const project = (current: Form, settings: typeof recovery) => {
    const request = generate(current, settings);
    return mergeValues(request.overrides, { model: { localPath: current.localPath } });
  };
  const baseline = useMemo(() => defaultsRequest && seed ? project(seed, initialRecovery) : {}, [defaultsRequest]);
  const current = useMemo(() => defaultsRequest ? project(form, recovery) : {}, [defaultsRequest, form, recovery]);
  const draftText = () => yamlBuffer ?? customYaml(current, form.edits, parsed.values);
  const editDraft = (text: string) => {
    if (!variant || !defaultsRequest) return;
    invalidate();
    setYamlBuffer(text);
    const values = readYaml(text).values;
    if (!values) {
      setForm({ ...form, edits: text });
      return;
    }
    const next = syncMemberYaml(text, values, baseline, current, form, recovery, variant, gpuSpecs, project);
    setForm(next.form);
    setRecovery(next.recovery);
  };
  const helmOverrides = useMemo(() => helm.data && parseValues(helm.data.overrides), [helm.data]);
  const helmData = useMemo(() => {
    if (!helm.data || !yamlMode) return;
    return { defaults: helm.data.defaults, overrides: valuesYaml(mergeValues(helmOverrides, previewValues)) };
  }, [helm.data, helmOverrides, previewValues, yamlMode]);
  const helmSource = {
    data: helmData, loading: helm.loading, error: helm.error,
    load: async () => { if (!helmData) helm.retry(); return helmData; },
  };
  const draftCallbacks = useRef({ change: props.onDraftChange, validity: props.onValidityChange, selection: props.onSelectionChange });
  draftCallbacks.current = { change: props.onDraftChange, validity: props.onValidityChange, selection: props.onSelectionChange };
  useEffect(() => {
    if (!props.inline || loading || !entry || !variant || !context) return;
    let request: Record<string, unknown> | undefined;
    let failure = parsed.error || budgetState.error || (recipeLoading ? "正在加载配方…" : "");
    try {
      if (failure) throw new Error(failure);
      if (affinityInvalid(form.affinity)) throw new Error("请修正节点亲和性规则。");
      if (!inputsAnswered(inputs, form.inputs)) throw new Error("请填写配方要求的输入。");
      request = requestFor(form) as Record<string, unknown>;
    } catch (cause) { failure = cause instanceof Error ? cause.message : String(cause); }
    const autoModelLabelKey = props.resolveModelLabel?.(form.localPath || "")?.trim() || undefined;
    const currentSelection = { ...selection, recipeVersion: selection.recipeVersion || variant.version, minCards: budgetState.counts?.minCards ?? selection.minCards, maxCards: budgetState.counts?.maxCards ?? selection.maxCards };
    const commonYaml = ["sloRequirement", "cart", "serviceMonitor", "cache", "continuationGateway", "localKVOffload", "storageKVOffload"];
    const originalEdits = readYaml(initialForm.current?.edits || "").values || {};
    const hasCommonChanges = COMMON_MEMBER_FORM_FIELDS.some((key) => JSON.stringify(form[key]) !== JSON.stringify(initialForm.current?.[key])) || commonYaml.some((key) => JSON.stringify(parsed.values?.[key]) !== JSON.stringify(originalEdits[key])) || JSON.stringify(recovery) !== JSON.stringify(recoverySettings(mergeValues(variant.values, context.profile?.extra)));
    const snapshot: MemberConfigDraft = { initialCards, capabilities: { chart: variant.chart, engine: variant.engine, sharedKvBackends: configuredSharedKvInfo({ profile: context.profile, variant, preset: form.preset, edits: parsed.values }).backends, baseValues: mergeValues(variant.values, context.profile?.extra), pinnedNode: pinnedNode ? { name: pinnedNode.Name, cards: pinnedNode.GPUs, freeCards: pinnedNode.gpusFree } : undefined }, hasCommonChanges, engine: variant.engine, groupId: props.gpuGroup.id, selection: currentSelection, planRequest: request, editorState: { form: structuredClone(form) as unknown as Record<string, unknown>, recovery: structuredClone(recovery) as unknown as Record<string, unknown> }, defaultCeiling, applyWith: method, error: failure || undefined, initialLocalPath: props.draft?.initialLocalPath ?? initialForm.current?.localPath ?? "", autoModelLabelKey, changedCount: Object.keys(form).filter((key) => JSON.stringify(form[key as keyof Form]) !== JSON.stringify(initialForm.current?.[key as keyof Form])).length };
    draftCallbacks.current.change?.(snapshot);
    draftCallbacks.current.validity?.(!failure);
    draftCallbacks.current.selection?.(currentSelection);
  }, [loading, form, recovery, method, entry, selection, recipeLoading, context, props.resolveModelLabel]);

  const compose = async (save: boolean) => {
    if (!context || !entry || !variant || busy || recipeLoading) return;
    const ticket = ++operation.current;
    setBusy(true);
    setError("");
    try {
      if (parsed.error) throw new Error(parsed.error);
      if (affinityInvalid(form.affinity))
        throw new Error("请修正节点亲和性规则后再保存。");
      if (!inputsAnswered(inputs, form.inputs))
        throw new Error("请填写配方要求的输入后再保存。");
      if (budgetState.error) throw new Error(budgetState.error);
      const request = requestFor(form);
      memberCardCounts(
        mergeValues(
          variant.values,
          context.profile?.extra,
          request.overrides,
          parseValues(request.editsYAML || ""),
        ),
        variant,
        effectiveGroup,
      );
      const composed = (await props.adapter.compose(
        structuredClone(request) as Record<string, unknown>,
        lifecycle.current?.signal,
      )) as unknown as Plan;
      if (!active.current || ticket !== operation.current) return;
      validateMemberPlan(composed, request, props, variant, gpuSpecs);
      const counts = memberCardCounts(
        planValues(composed),
        variant,
        effectiveGroup,
      );
      const compared = (await props.adapter.diff(
        composed.hash,
        lifecycle.current?.signal,
      )) as unknown as DiffResult;
      if (!active.current || ticket !== operation.current) return;
      if (
        compared.planHash !== composed.hash ||
        compared.exists !== false ||
        compared.changed !== true ||
        !compared.output?.trim()
      )
        throw new Error("成员必须生成非空的安装差异，且发布名称尚未存在。");
      const result: InferenceMemberConfigSaveResult = {
        selection: {
          recipeId: variant.id,
          recipeVersion:
            composed.source.version ||
            selection.recipeVersion ||
            variant.version,
          minCards: counts.minCards,
          maxCards: counts.maxCards,
        },
        planRequest: request as Record<string, unknown>,
        plan: composed as unknown as Record<string, unknown>,
        diff: compared as unknown as Record<string, unknown>,
        applyWith: method,
        device: props.gpuGroup.product,
        minReplicas: counts.minReplicas,
        maxReplicas: counts.maxReplicas,
        warnings: [
          ...new Set([...(composed.warnings ?? []), ...counts.warnings]),
        ],
      };
      setPlan(composed);
      setDiff(compared);
      if (save) {
        await props.onSave(structuredClone(result));
        if (active.current) {
          setDirty(false);
          props.onCancel();
        }
      }
    } catch (failure) {
      if (active.current && ticket === operation.current)
        setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      if (active.current && ticket === operation.current) setBusy(false);
    }
  };
  const cancel = () => {
    lifecycle.current?.abort();
    operation.current += 1;
    active.current = false;
    props.onCancel();
  };

  const resources = (
    <div className="fleet-member-usage" aria-live="polite">
      <Cpu aria-hidden className="size-5 shrink-0 text-muted-foreground" />
      <div className="min-w-0">
        <div className="fleet-member-usage-caption flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
          <span>GPU 用量</span>
          {budget && <span>每副本 {budget.cardsPerReplica} 卡{effectiveGroup.freeCards != null && ` · 可用 ${effectiveGroup.freeCards} 卡`}</span>}
        </div>
        <div className="text-sm font-medium tabular-nums" aria-label="GPU 用量">
          {counts ? `${cards} 卡 · ${replicas} 个副本` : "请检查副本配置"}
        </div>
      </div>
    </div>
  );
  const strategy = (
    <RecipeReplicaSetting
      form={form}
      onChange={change}
      defaults={effectiveWizardValues(variant?.values, form.edits, { profile: context?.profile, preset: form.preset })}
      disabledReason={pd?.enabled ? t("wizard.scale.pdUnsupported") : budget?.lws ? t("wizard.scale.lwsUnsupported") : undefined}
    />
  );
  const yamlTitle = (
    <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
      <h3 className="text-sm font-semibold">{t("wizard.yaml.title")}</h3>
      <span role="status" className={failed ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
        {t(copied ? "wizard.yaml.copied" : failed ? "wizard.yaml.copyFailed" : "wizard.yaml.locate")}
      </span>
      <span className="text-xs text-muted-foreground">{t("deploy.overrides.warning")}</span>
    </div>
  );
  return (
    <div
      ref={editor}
      className={`flex h-full min-h-0 flex-col gap-4${fullscreen ? " ms-wizard-yaml-fullscreen" : ""}`}
      aria-label="编辑服务配置"
    >
      <div className={props.inline ? "fleet-member-toolbar flex shrink-0 items-center justify-between gap-3 border-b border-border px-5 py-2.5" : undefined}>
        {props.inline && yamlMode && yamlTitle}
      {(!props.inline || !yamlMode) && <nav className={props.inline ? "flex min-w-0 items-center gap-1" : "flex shrink-0 flex-wrap gap-2"} aria-label="配置章节">
        {WIZARD_STEPS.filter((item) => !props.inline || item !== "review").map((item) => (
          <Button
            key={item}
            type="button"
            size={props.inline ? "sm" : "default"}
            variant={step === item ? "secondary" : "ghost"}
            aria-current={step === item ? "step" : undefined}
            onClick={() => setStep(item)}
          >
            {!props.inline && item === "basics" ? "选择模型与配方" : SECTION_LABELS[item]}
          </Button>
        ))}
      </nav>}
        {props.inline && (
          <div className="flex shrink-0 items-center gap-2">
            {!yamlMode && props.toolbarActions}
            {yamlMode && (
              <Button type="button" size="sm" variant="ghost" onClick={toggleFullscreen} aria-pressed={fullscreen}>
                {t(fullscreen ? "wizard.yaml.exitFullscreen" : "wizard.yaml.fullscreen")}
              </Button>
            )}
            <label htmlFor={yamlModeId} className="cursor-pointer text-sm font-medium">
              {t("deploy.overrides.editYaml")}
            </label>
            <Switch
              id={yamlModeId}
              aria-label={t("deploy.overrides.editYaml")}
              checked={yamlMode}
              onCheckedChange={(checked) => {
                if (!checked) exitFullscreen();
                setYamlBuffer(undefined);
                setYamlMode(checked);
              }}
            />
          </div>
        )}
      </div>
      <div className={props.inline ? `min-h-0 flex-1 overflow-y-auto px-5 pb-4${yamlMode ? " ms-wizard-yaml-body" : ""}` : "min-h-0 flex-1 overflow-y-auto"}>
        {(error || (props.inline && props.draft?.error)) && (
          <Alert
            variant="destructive"
            className="mb-4 max-h-32 overflow-y-auto"
          >
            <AlertDescription>{error || props.draft?.error}</AlertDescription>
          </Alert>
        )}
        {loading && (
          <div className="fleet:flex fleet:h-full fleet:min-h-[360px] fleet:w-full fleet:items-center fleet:justify-center">
            <Spinner size="lg" className="fleet:size-10 fleet:shrink-0" text="正在加载配置参数…" />
          </div>
        )}
        {!loading && context && entry && variant && (
          <fieldset
            disabled={busy || recipeLoading}
            className="flex min-w-0 flex-col gap-4"
          >
            {props.inline && yamlMode && (
              <WizardYamlWorkspace
                initiallyEditing
                draft={draftText()}
                onDraftChange={editDraft}
                onCopyField={copy}
                source={helmSource}
                onRetry={helm.retry}
              />
            )}
            {(!props.inline || !yamlMode) && <>
            {step === "basics" && (
              <>
                {!props.inline && <SectionCard
                  title={entry.model.displayName || entry.model.name}
                >
                  <p className="text-sm text-muted-foreground">
                    {entry.model.source.hf}
                  </p>
                </SectionCard>}
                {!props.inline && <div className="grid gap-4 lg:grid-cols-2">
                  <WizardRecipeColumn
                    variants={context.model.model.variants.filter(
                      (item) =>
                        memberRecipeMatches(item, props.gpuGroup) &&
                        (item.id === context.model.variant.id ||
                          props.adapter.loadRecipeVersion ||
                          Object.hasOwn(item, "values")),
                    )}
                    selectedVariantId={selection.recipeId}
                    onSelectVariant={(id) => void selectRecipe(id)}
                    nodes={context.nodes}
                    gpuSpecs={gpuSpecs}
                  />
                  <WizardDetailColumn
                    catalogName={catalog}
                    selectedModel={entry.model}
                    entry={entry}
                    variant={variant}
                    version={selection.recipeVersion || variant.version}
                    latestVersion={variant.version}
                    versions={[]}
                    onVersionChange={(version) =>
                      void selectRecipe(selection.recipeId, version)
                    }
                    chartRange={false}
                    chart={{
                      options: [],
                      loading: false,
                      pinned: false,
                      keep: false,
                    }}
                    chartVersion={variant.chart.version}
                    onChartVersionChange={() => {}}
                    nodes={context.nodes}
                    gpuSpecs={gpuSpecs}
                  />
                </div>}
                <div className="fleet-member-basics">
                  <FloatingField label="配方版本">
                    <FieldSelect
                      aria-label="配方版本"
                      value={selection.recipeVersion || variant.version}
                      options={[...new Set([variant.version, ...versions])].map(
                        (version) => ({ value: version, label: version }),
                      )}
                      onValueChange={(version) => void selectRecipe(selection.recipeId, version)}
                      disabled={!props.adapter.loadRecipeVersion || versions.length === 0}
                    />
                  </FloatingField>
                  {strategy}
                  {resources}
                </div>
                {!props.inline && budgetState.error && <p role="alert" className="text-sm text-destructive">{budgetState.error}</p>}
                {props.inline && <MemberRuntimeDiagram values={mergeValues(rawValues, previewValues, parsed.values ?? {})} engine={variant.engine} chart={`${variant.chart.name} ${variant.chart.version}`} product={props.gpuGroup.product} cards={cards} replicas={replicas} onNavigate={setStep} />}

              </>
            )}
            {step === "runtime" && (
              <>
                <WizardRuntimeStep
                  form={form}
                  onChange={change}
                  defaultId={displayDefaultId}
                  submitted={false}
                  entry={entry}
                  inputs={inputs}
                  variant={variant}
                  chartLabel={`${variant.chart.name} ${variant.chart.version}`}
                  cluster={context.cluster}
                  nodes={context.nodes}
                  gpuSpecs={gpuSpecs}
                  gpuOptions={[props.gpuGroup.product]}
                  gpuResources={vendorResources(
                    gpuSpecs ?? [],
                    variant.requires.vendor,
                  )}
                  pd={pd}
                  defaultImage={imageOf(variant, entry.imageRepository)}
                  cache={cacheCard(context.profile, variant, variant.chart)}
                  presets={context.profile?.presets}
                  taints={clusterTaints(context.nodes)}
                  llm={context.cluster.llmservice}
                  llmsvcBlock={llmsvcBlock(
                    context.cluster.llmservice,
                    entry.schema,
                  )}
                  method={method}
                  onMethodChange={(next) => {
                    invalidate();
                    setMethod(next);
                  }}
                  bindingLocked
                  inline={props.inline}
                  localPathHelper={props.localPathHelper}
                />
                {!props.inline && (
                  <FormSection title="启动参数与环境变量">
                    <p className="text-xs text-muted-foreground">
                      通过 extraArgs、extraEnv 等 Chart 配置设置启动参数和环境变量。
                    </p>
                    <OverrideYaml value={form.edits} onChange={(edits) => change({ edits })} />
                  </FormSection>
                )}
                <FormSection title={t("deploy.sections.resources")}>
                  <ResourceRows
                    base={helmResources({
                      defaults: valuesYaml(variant.values ?? {}),
                      overrides: valuesYaml(context.profile?.extra ?? {}),
                    })}
                    resources={form.resources}
                    custom={form.customResources}
                    onChange={change}
                  />
                  <Tolerations
                    rows={form.tolerations}
                    taints={clusterTaints(context.nodes)}
                    onChange={(tolerations) => change({ tolerations })}
                  />
                  {form.affinity.length > 0 && (
                    <AffinityRules
                      rules={form.affinity}
                      onChange={(affinity) => change({ affinity })}
                    />
                  )}
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() =>
                      change({
                        affinity: [
                          ...form.affinity,
                          ...affinityRules({
                            affinity: {
                              nodeAffinity: {
                                requiredDuringSchedulingIgnoredDuringExecution:
                                  {
                                    nodeSelectorTerms: [
                                      {
                                        matchExpressions: [
                                          {
                                            key: "kubernetes.io/hostname",
                                            operator: "In",
                                            values: [],
                                          },
                                        ],
                                      },
                                    ],
                                  },
                              },
                            },
                          }),
                        ],
                      })
                    }
                  >
                    添加节点亲和性
                  </Button>
                </FormSection>
              </>
            )}
            {step === "cache" && (
              <WizardCacheStep
                form={form}
                onChange={change}
                variant={variant}
                profile={context.profile}
                pd={pd}
              />
            )}
            {step === "scale" && (
              <>
                {budgetState.error && !props.inline && (
                  <p role="alert" className="text-sm text-destructive">
                    {budgetState.error}
                  </p>
                )}
                <WizardScaleStep
                  budget={budget}
                  counts={counts}
                  freeCards={effectiveGroup.freeCards}
                  defaultCeiling={defaultCeiling}
                  form={form}
                  onChange={change}
                  variant={variant}
                  profile={context.profile}
                  pd={pd}
                />
              </>
            )}
            {step === "operations" && (
              <>
                <WizardOperationsStep
                  form={form}
                  onChange={change}
                  variant={variant}
                  profile={context.profile}
                  defaultId={displayDefaultId}
                  routeEntrypointMissing={!context.profile?.route?.nginxService}
                  recovery={recovery}
                  onRecoveryChange={(patch) => {
                    invalidate();
                    setRecovery((previous) => ({ ...previous, ...patch }));
                  }}
                  bindingLocked
                />
                <RouteExtras
                  form={form}
                  onChange={change}
                  options={routeOptions}
                />
                <RouteExtras
                  form={form}
                  onChange={change}
                  options={routeOptions}
                  mode="adaptive"
                />
              </>
            )}
            {step === "review" && (
              <>
                <SectionCard title="配置摘要">
                  <dl className="grid gap-2 text-sm sm:grid-cols-2">
                    <div>
                      <dt className="text-muted-foreground">模型</dt>
                      <dd>{entry.model.displayName || entry.model.name}</dd>
                    </div>
                    <div>
                      <dt className="text-muted-foreground">配方与版本</dt>
                      <dd>
                        {variant.id} ·{" "}
                        {selection.recipeVersion || variant.version}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-muted-foreground">卡数范围</dt>
                      <dd>
                        {cards}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-muted-foreground">副本范围</dt>
                      <dd>
                        {replicas}
                      </dd>
                    </div>
                  </dl>
                </SectionCard>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  {yamlTitle}
                  <div className="flex items-center gap-2">
                    <Badge variant="info">{variant.engine || "-"}</Badge>
                    <Badge variant="outline">{variant.chart.name} {variant.chart.version}</Badge>
                  </div>
                </div>
                <WizardYamlWorkspace
                  draft={form.edits}
                  onDraftChange={(edits) => change({ edits })}
                  onCopyField={copy}
                  source={{
                    data: {
                      defaults: valuesYaml(variant.values ?? {}),
                      overrides: valuesYaml(
                        mergeValues(
                          context.profile?.extra ?? {},
                          previewValues,
                        ),
                      ),
                    },
                    loading: false,
                    error: null,
                    load: async () => undefined,
                  }}
                />
                <SectionCard title="部署计划">
                  <CodeBlock
                    language="json"
                    value={
                      plan
                        ? JSON.stringify(plan, null, 2)
                        : "生成预览后可查看部署计划。"
                    }
                  />
                </SectionCard>
                <SectionCard title="部署差异">
                  <CodeBlock
                    language="diff"
                    value={diff?.output || "生成预览后可查看部署差异。"}
                  />
                </SectionCard>
              </>
            )}
            </>}
          </fieldset>
        )}
      </div>
      {!props.inline && <div className="flex shrink-0 justify-end gap-2 border-t bg-background pt-4">
        <Button type="button" variant="ghost" onClick={cancel}>
          取消
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={loading || busy || recipeLoading || !entry}
          onClick={() => void compose(false)}
        >
          生成预览
        </Button>
        <Button
          type="button"
          disabled={loading || busy || recipeLoading || !entry}
          onClick={() => void compose(true)}
        >
          {busy ? "正在生成…" : "保存配置"}
        </Button>
      </div>}
    </div>
  );
}
