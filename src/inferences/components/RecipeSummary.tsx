import { Box } from "lucide-react";
import { useState } from "react";
import { useQueries } from "@tanstack/react-query";
import type { CatalogModelResource, CatalogVariantResource } from "@modelsphere/plugin-sdk";
import { Badge, Button, Checkbox, PropertyList, Sheet, SheetBody, SheetContent, SheetDescription,
  SheetHeader, SheetTitle, Spinner, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@modelsphere/ui";
import { stringify } from "yaml";
import { api, type ModelVariant, type Variant, type ModelResponse, type Deployment } from "@swiss/lib/api";
import { gpuModels, vendorLabel } from "@swiss/lib/gpu";
import { useResourcePresentations } from "@inferences/extensions/surface";
import { useT } from "../i18n";
import { deploymentCount, recipeFacts } from "../recipe-summary";

export type Recipe = {
  summary: ModelVariant;
  detail?: Variant;
  facts: Record<string, string>;
  loading: boolean;
  deployments?: number;
};

export function useRecipes(catalog: string, model: ModelResponse | undefined, deployments?: Deployment[]): Recipe[] {
  const variants = model?.model.variants ?? [];
  const resolved = model?.variant;
  const matches = (a: ModelVariant | undefined, b: ModelVariant) =>
    a?.id === b.id && a.version === b.version && a.digest === b.digest;
  const name = model?.model.name ?? "";
  const queries = useQueries({
    queries: variants.map((v) => ({
      queryKey: ["model", catalog, name, v.id, v.version, v.digest],
      queryFn: async () => {
        const { variant } = await api.model(name, { catalog, variant: v.id, version: v.version });
        if (!matches(variant, v)) throw new Error("Recipe revision changed");
        return variant;
      },
      enabled: !!catalog && !matches(resolved, v),
      staleTime: 60000,
      retry: false,
    })),
  });
  return variants.map((summary, index) => {
    const detail = matches(resolved, summary) ? resolved : queries[index].data;
    return {
      summary,
      detail,
      facts: detail ? Object.fromEntries(recipeFacts(detail)) : {},
      loading: !detail && queries[index].isPending,
      deployments: deployments && deploymentCount(deployments, catalog, name, summary),
    };
  });
}

export function RecipeSummaryExtensions({ model, summary, compact = false }: { model: CatalogModelResource; summary: ModelVariant; compact?: boolean }) {
  const sections = useResourcePresentations<CatalogVariantResource & { compact: boolean }>({
    resourceType: "catalog-variant",
    resourceKey: JSON.stringify([model.catalog, model.model.name, summary.id, summary.version, summary.digest]),
    resource: { ...model, variant: summary, compact },
  }, "collection.card.summary", true);
  return <>{sections.map(({ content }) => content)}</>;
}

function hardware(summary: ModelVariant, t: ReturnType<typeof useT>) {
  const r = summary.requires;
  const gpu = r.gpuProduct?.length ? gpuModels(r).join(" / ") : t("model.anyGpu", { vendor: vendorLabel(r.vendor) });
  return `${gpu} × ${r.gpus}${r.nodes && r.nodes > 1 ? " × " + t("recipe.nodes", { n: r.nodes }) : ""}`;
}

function topology({ topology, rdma }: ModelVariant["requires"], t: ReturnType<typeof useT>) {
  return [topology === "single-node" ? t("recipe.single") : topology, rdma && "RDMA"].filter(Boolean).join(" · ");
}

function fields({ summary, detail, facts, deployments }: Recipe, t: ReturnType<typeof useT>) {
  return [
    ["hardware", hardware(summary, t)],
    ["topology", topology(summary.requires, t)],
    ...Object.entries(facts),
    ["image", detail?.image?.tag || ""],
    ["chart", `${summary.chart.name} ${summary.chart.version}`],
    ["deployed", deployments == null ? "" : String(deployments)],
  ].filter(([, value]) => value);
}

export function RecipeParameters({ recipe }: { recipe: Recipe }) {
  const t = useT();
  const { summary, loading, facts } = recipe;
  if (loading) return <div className="fleet-recipe-loading"><Spinner size="sm" variant="ring" /></div>;
  const gpu = hardware(summary, t);
  const layout = [topology(summary.requires, t), facts.parallel].filter(Boolean).join(" · ");
  const sg = summary.engine === "sglang";
  return <dl className="fleet-recipe-facts" aria-label={t("recipe.params")}>
    <div>
      <dt>{t("recipe.hardware")}</dt>
      <dd className="fleet-recipe-hardware">
        <span title={gpu}>{gpu.replaceAll("NVIDIA-GeForce-RTX-", "RTX ")}</span>
        {layout && <small>{layout}</small>}
      </dd>
    </div>
    <div>
      <dt>{t("recipe.context")}</dt>
      <dd>{facts.context ? <>{facts.context.replace(/ tokens$/, "")}<small> tokens</small></> : "—"}</dd>
    </div>
    <div>
      <dt>{t(sg ? "recipe.requests" : "recipe.sequences")}</dt>
      <dd>{(sg ? facts.requests : facts.sequences) || "—"}</dd>
    </div>
  </dl>;
}

export function RecipeBuild({ recipe }: { recipe: Recipe }) {
  const t = useT();
  const { summary, detail, loading } = recipe;
  const chart = [summary.chart.name, summary.chart.version].filter(Boolean).join(" ");
  return <div className="fleet-recipe-build">
    {detail?.image?.tag && <span title={detail.image.tag}><Box aria-hidden />{t("recipe.imageShort")} {detail.image.tag}</span>}
    {chart && <span title={chart}>{t("recipe.chart")} {chart}</span>}
    {!loading && !detail && <span title={t("recipe.unavailable")}>{t("recipe.unavailable")}</span>}
  </div>;
}

export function RecipeDetails({ recipe, model, onClose }: { recipe: Recipe; model: CatalogModelResource; onClose: () => void }) {
  const t = useT();
  const { summary, detail, loading } = recipe;
  const data = fields(recipe, t);
  const label = (key: string) => t(`recipe.${key}`);
  const features = data.filter(([, value]) => value === "on");
  return <Sheet open dismissible onOpenChange={(open) => { if (!open) onClose(); }}>
    <SheetContent size="md">
      <SheetHeader>
        <SheetTitle className="break-all">{summary.id} · v{summary.version}</SheetTitle>
        <SheetDescription>{[summary.engine, summary.description].filter(Boolean).join(" · ")}</SheetDescription>
      </SheetHeader>
      <SheetBody className="min-h-0 space-y-4 overflow-auto px-5 pb-4">
        <RecipeSummaryExtensions model={model} summary={summary} />
        <PropertyList columns={2} items={data.filter(([, value]) => value !== "on")
          .map(([key, value]) => ({ label: label(key), value }))} />
        {features.length > 0 && <div className="flex flex-wrap gap-2">
          {features.map(([key]) => <Badge key={key} variant="secondary">{label(key)}</Badge>)}
        </div>}
        {loading ? <div className="fleet-recipe-loading"><Spinner size="sm" variant="ring" /></div> : !detail ? <span className="text-xs text-muted-foreground">{t("recipe.unavailable")}</span> :
          <details className="rounded-lg border p-3">
            <summary className="cursor-pointer text-sm font-medium text-primary">{t("recipe.config")}</summary>
            <pre className="mt-3 overflow-auto whitespace-pre-wrap break-all text-xs">{stringify(detail)}</pre>
          </details>}
      </SheetBody>
    </SheetContent>
  </Sheet>;
}

export function RecipeCompare({ model, recipes }: { model: CatalogModelResource; recipes: Recipe[] }) {
  const t = useT();
  const [ids, setIds] = useState<string[]>([]);
  const [onlyDiff, setOnlyDiff] = useState(false);
  const selected = recipes.filter(({ summary }) => ids.includes(summary.id));
  const columns = selected.map((recipe) => new Map([
    ["engine", recipe.summary.engine] as [string,string],
    ...fields(recipe, t).map(([k,v]): [string,string] => [k, v === "on" ? t("recipe.enabled") : v]),
  ]));
  const rows = [...new Set(columns.flatMap((column) => Array.from(column.keys())))]
    .filter((key) => !onlyDiff || (key !== "deployed" && new Set(columns.map((c) => c.get(key))).size > 1));
  if (recipes.length < 2) return null;
  return <>
    <div className="flex justify-end">
      <Button size="sm" variant="outline" onClick={() => setIds(recipes.slice(0, 2).map((r) => r.summary.id))}>{t("recipe.compare")}</Button>
    </div>
    {ids.length > 0 && <Sheet open dismissible onOpenChange={(open) => { if (!open) setIds([]); }}>
      <SheetContent size="2xl">
        <SheetHeader>
          <SheetTitle>{t("recipe.compare")}</SheetTitle>
          <SheetDescription>{t("recipe.compareHint")}</SheetDescription>
        </SheetHeader>
        <SheetBody className="min-h-0 space-y-4 overflow-auto px-5 pb-4">
          <div className="flex flex-wrap gap-3">
            {recipes.map(({ summary: { id } }) => <label key={id} className="flex items-center gap-2 text-sm">
              <Checkbox checked={ids.includes(id)} disabled={ids.includes(id) ? ids.length === 1 : ids.length >= 4}
                onCheckedChange={(on) => setIds(on ? [...ids, id] : ids.filter((item) => item !== id))} />{id}
            </label>)}
          </div>
          <label className="flex items-center gap-2 text-sm"><Checkbox checked={onlyDiff} onCheckedChange={setOnlyDiff} />{t("recipe.onlyDiff")}</label>
          {selected.length < 2 ? <p>{t("recipe.selectMore")}</p> : <>
            {selected.some((item) => !item.detail && !item.loading) && <p>{t("recipe.unavailable")}</p>}
            <Table className="fleet-recipe-comparison">
              <TableHeader><TableRow><TableHead>{t("recipe.item")}</TableHead>
                {selected.map(({ summary }) => <TableHead key={summary.id}>{summary.id} · v{summary.version}</TableHead>)}
              </TableRow></TableHeader>
              <TableBody>
                {rows.map((key) =>
                  <TableRow key={key}><TableCell>{t(`recipe.${key}`)}</TableCell>
                    {columns.map((col, i) => <TableCell key={selected[i].summary.id}>{col.get(key) ?? "—"}</TableCell>)}
                  </TableRow>)}
                {!rows.length && <TableRow><TableCell colSpan={selected.length + 1}>{t("recipe.noDiff")}</TableCell></TableRow>}
                {!onlyDiff && <TableRow className="fleet-recipe-extras"><TableCell>{t("recipe.additional")}</TableCell>{selected.map(({ summary }) =>
                  <TableCell key={summary.id} className="whitespace-normal"><RecipeSummaryExtensions model={model} summary={summary} /></TableCell>)}</TableRow>}
              </TableBody>
            </Table>
          </>}
        </SheetBody>
      </SheetContent>
    </Sheet>}
  </>;
}
