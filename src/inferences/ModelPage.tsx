import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  DetailHeader,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Empty,
  EmptyHeader,
  EmptyTitle,
  PanelTabs,
  PropertyList,
  SectionCard,
  DetailLoadState,
  LoadingOverlay,
  Tabs,
  TabsContent,
  cn,
} from "@modelsphere/ui";
import { ChevronRight, Layers, MoreHorizontal, TriangleAlert } from "lucide-react";
import type { CatalogModelResource, CatalogVariantResource } from "@modelsphere/plugin-sdk";
import { useResourcePresentations } from "@inferences/extensions/surface";
import { usePermissions, useModulePath } from "@modelsphere/plugin-sdk";
import { api, ApiError, type GPUSpec, type Node } from "@swiss/lib/api";
import { httpLink, sharedVersion } from "@swiss/lib/catalog";
import { RecipeDetails, RecipeSummaryExtensions, RecipeParameters, RecipeCompare, RecipeBuild, useRecipes, type Recipe } from "./components/RecipeSummary";
import { allDeploymentsQuery } from "./dashboard-api";
import { useCatalogChoice } from "@swiss/components/CatalogChoice";
import { useT } from "@inferences/i18n";
import { catalogPath, fitness } from "@inferences/catalog-lib";
import { buildFleetCreatePath } from "./path";
import { parse } from "yaml";
import { recipeOrigin } from "./recipe-summary";
import { metadataFile, readFile } from "@inferences/catalog-write-api";
import { FileSheet, type FileTarget } from "@inferences/components/FileSheet";
import { useCatalogWrite } from "@inferences/components/useCatalogWrite";
import { VariantEditSheet, type VariantEdit } from "@inferences/components/VariantEditSheet";
import { VariantDeleteDialog, type VariantDeleteTarget } from "@inferences/components/VariantDeleteDialog";

export function ModelPage() {
  const t = useT();
  const p = useModulePath();
  const { hasPermission } = usePermissions();
  const navigate = useNavigate();
  const location = useLocation();
  const { name = "" } = useParams();
  const [params, setParams] = useSearchParams();
  const choice = useCatalogChoice();
  const qc = useQueryClient();
  // The default variant resolved, for what only its file says: the served name.
  const model = useQuery({
    queryKey: ["model", choice.selected, name, "", ""],
    queryFn: () => api.model(name, { catalog: choice.selected }),
    enabled: !!choice.selected,
  });
  const deployments = useQuery({
    ...allDeploymentsQuery, enabled: !!model.data && hasPermission("inference-fleets.view"), retry: false, staleTime: 30000,
  });
  const recipes = useRecipes(choice.selected, model.data, hasPermission("inference-fleets.view") ? deployments.data?.deployments : undefined);
  const modelResource: CatalogModelResource | undefined = model.data && !model.error && !choice.isPending ? {
    catalog: choice.selected,
    model: model.data.model,
    schema: model.data.schema,
    localPath: model.data.localPath,
    servedName: model.data.variant.servedName,
  } : undefined;
  const modelContext = modelResource ? {
    resourceType: "catalog-model",
    resourceKey: JSON.stringify([modelResource.catalog, modelResource.model.name]),
    resource: modelResource,
  } : null;
  const modelActions = useResourcePresentations(modelContext, "resource.header.actions", true);
  const extensionTabs = useResourcePresentations(modelContext, "resource.tabs")
    .flatMap(({ key, content, tab }) => tab ? [{
      value: `plugin:${key}`,
      label: tab.title,
      order: tab.order ?? 999,
      content,
    }] : [])
    .sort((a, b) => a.order - b.order || a.value.localeCompare(b.value));
  const requestedTab = params.get("tab");
  const requestedVariant = params.get("variant");
  const variantRef = useRef<HTMLLIElement>(null);
  const tab = requestedTab === "info" ? "info" : extensionTabs.find(({ value }) => value === requestedTab)?.value ?? "variants";
  const index = useQuery({ queryKey: ["catalog", choice.selected], queryFn: () => api.catalog(choice.selected), enabled: !!choice.selected });
  const nodes = useQuery({ queryKey: ["nodes"], queryFn: api.nodes, retry: false });
  const gpus = useQuery({ queryKey: ["profile"], queryFn: api.profile, retry: false }).data?.profile?.nodes?.gpus;
  useEffect(() => {
    const card = variantRef.current;
    if (tab !== "variants" || !card || choice.isPending) return;
    const frame = requestAnimationFrame(() => {
      card.scrollIntoView({ block: "nearest", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
      card.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [tab, requestedVariant, choice.isPending, choice.selected, name, model.data]);
  const cluster = useQuery({ queryKey: ["cluster"], queryFn: api.cluster });
  const onDeploy = hasPermission("inference-fleets.create") && cluster.data?.allowDeploy
    ? (params: { model: string; catalog: string; variant?: string }) => navigate(buildFleetCreatePath(params), {
      state: { from: location.pathname + location.search + location.hash, originState: location.state },
    }) : undefined;
  const w = useCatalogWrite(choice.selected);
  const writable = w.editable;
  const metadata = useQuery({
    queryKey: ["model", choice.selected, name, "origins", model.data?.ref],
    enabled: writable && model.data?.schema === "v2",
    queryFn: async () => {
      const file = await readFile(choice.selected, metadataFile(name));
      return parse(file.text, { maxAliasCount: 50 }) as unknown;
    },
    retry: false,
    gcTime: 0,
  });
  const [editing, setEditing] = useState<VariantEdit | null>(null);
  const [editingFile, setEditingFile] = useState<FileTarget | null>(null);
  const [deleting, setDeleting] = useState<VariantDeleteTarget | null>(null);
  // swissd drops its cached index on a write, so a refetch shows the commit.
  const written = () => {
    void qc.invalidateQueries({ queryKey: ["model", choice.selected, name] });
    void qc.invalidateQueries({ queryKey: ["catalog", choice.selected] });
  };

  const setParam = (k: string, v?: string) =>
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      if (v) next.set(k, v);
      else next.delete(k);
      return next;
    }, { replace: true, state: location.state });

  const back = () => location.state?.fromList ? navigate(-1) : navigate(p(catalogPath(choice.selected)));
  const page = (body: React.ReactNode) => (
    <div className="relative h-full overflow-auto bg-surface-page">
      <LoadingOverlay loading={model.isRefetching} className="top-0" />
      <div className="flex flex-col gap-4 p-4">{body}</div>
    </div>
  );

  if (!modelResource || !model.data || !choice.selected) {
    const error = choice.error || model.error;
    const pending = !error && (choice.isPending || (!!choice.selected && model.isPending));
    const forbidden = error instanceof ApiError && error.status === 403;
    return <DetailLoadState title={name} backLabel={t("model.back")} onBack={back}
      tabs={[{ value: "variants", label: t("model.tabs.variants") }, { value: "info", label: t("model.tabs.info") }]}
      tab={tab} onTabChange={(value) => setParam("tab", value)}
      situation={pending ? undefined : forbidden ? "forbidden" : choice.selected || error ? "error" : "unavailable"}
      message={forbidden ? undefined : t("loadState.model")}
      onRetry={error && !forbidden ? () => void (choice.error ? cluster.refetch() : model.refetch()) : undefined} />;
  }

  const { model: m, variant: resolved, schema } = model.data;
  const deprecated = m.deprecated;
  const recipeResource = { ...modelResource, site: index.data?.site, metadata: metadata.data };
  const sorted = [...recipes].sort((a, b) => Number(!!b.summary.default) - Number(!!a.summary.default));
  const variants = sorted.map(({ summary }) => summary);
  // On v1 every variant is at its entry's version; on v2 each is at its own.
  const shared = sharedVersion(variants);
  const digest = shared ? variants[0].digest : undefined;

  return page(
    <Tabs value={tab} onValueChange={(v) => setParam("tab", v === "variants" ? undefined : v)} className="flex-col gap-4">
      <DetailHeader
        onBack={back}
        backLabel={t("model.back")}
        title={m.displayName || m.name}
        subtitle={m.description}
        notice={deprecated ? { tone: "warning", title: t("model.deprecated", { reason: typeof deprecated === "string" ? deprecated : "" }) } : undefined}
        actions={[
          ...(writable
            ? [
                {
                  key: "edit-model",
                  label: t("catalogWrite.editModel"),
                  onClick: () =>
                    setEditingFile({
                      catalog: choice.selected,
                      file: metadataFile(name),
                      label: `models/${name}/metadata.yaml`,
                      title: t("catalogWrite.editModelTitle", { model: m.displayName || name }),
                      description: t("catalogWrite.editModelDescription", { model: name }),
                    }),
                },
                {
                  key: "add-variant",
                  label: t("variantWrite.add"),
                  onClick: () => setEditing({ kind: "add", catalog: choice.selected, model: name, from: resolved.id, ids: m.variants.map((v) => v.id) }),
                },
              ]
            : []),
          ...(onDeploy ? [{ key: "deploy", label: t("model.deploy"), onClick: () => onDeploy({ model: name, catalog: choice.selected }) }] : []),
        ]}
        additionalActions={modelActions.length ? modelActions.map(({ content }) => content) : undefined}
        meta={[
          { label: t("model.fields.family"), value: m.family || "-" },
          { label: t("model.fields.source"), value: <span title={m.source.hf}>{m.source.hf}</span> },
          { label: t("model.fields.version"), value: shared ?? t("model.perVariant") },
          {
            label: t("model.fields.schema"),
            value:
              schema === "v1" ? (
                <Badge variant="warning" title={t("catalog.legacyHint")}>
                  {t("catalog.legacy")}
                </Badge>
              ) : (
                schema
              ),
          },
        ]}
        metaColumns={4}
      />
      {w.missingToken && (
        <Alert variant="warning">
          <TriangleAlert />
          <AlertDescription>
            {t("variantWrite.noToken")}{" "}
            <Link to={p("site-profile")} className="underline">
              {t("variantWrite.setToken")}
            </Link>
          </AlertDescription>
        </Alert>
      )}
      <div className="sticky top-0 z-20 flex items-center gap-3 bg-surface-page">
        <div className="min-w-0 flex-1">
          <PanelTabs
            items={[
              { value: "variants", label: t("model.tabs.variants"), count: variants.length },
              { value: "info", label: t("model.tabs.info") },
              ...extensionTabs,
            ]}
          />
        </div>
        {tab === "variants" && <RecipeCompare key={JSON.stringify([choice.selected, name])} model={recipeResource} recipes={sorted} />}
      </div>

      <TabsContent value="variants" className="p-0">
        {variants.length === 0 ? (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>{t("model.noVariants")}</EmptyTitle>
            </EmptyHeader>
          </Empty>
        ) : (
          <ul className="fleet-recipe-list" aria-label={t("recipe.name")}>
            {sorted.map((recipe) => {
              const v = recipe.summary;
              const targeted = v.id === requestedVariant;
              return (
                <li key={v.id} ref={targeted ? variantRef : undefined} data-variant-id={v.id}
                  aria-current={targeted || undefined} tabIndex={-1}>
                  <RecipeCard
                    recipe={recipe}
                    modelResource={recipeResource}
                    origin={recipeOrigin(metadata.data, v)}
                    nodes={nodes.data?.nodes}
                    gpus={gpus}
                    onDeploy={onDeploy ? () => onDeploy({ model: name, catalog: choice.selected, variant: v.id }) : undefined}
                    onEdit={writable ? () => setEditing({ kind: "edit", catalog: choice.selected, model: name, id: v.id }) : undefined}
                    onDelete={writable ? () => setDeleting({ catalog: choice.selected, model: name, id: v.id }) : undefined}
                  />
                </li>
              );
            })}
          </ul>
        )}
      </TabsContent>

      <TabsContent value="info" className="p-0">
        <SectionCard title={t("model.tabs.info")}>
          <PropertyList
            columns={1}
            labelClassName="w-28 shrink-0"
            items={[
              { label: t("model.fields.source"), value: [m.source.hf, m.source.revision].filter(Boolean).join(" @ ") },
              { label: t("model.fields.servedName"), value: resolved.servedName },
              { label: t("model.fields.version"), value: shared },
              { label: t("model.fields.digest"), value: digest && <code className="font-mono text-xs break-all">{digest}</code> },
              { label: t("model.fields.tags"), value: m.tags?.length ? m.tags.join(", ") : undefined },
              { label: t("model.fields.sizeLabel"), value: m.source.sizeGiB ? t("model.fields.size", { n: m.source.sizeGiB }) : undefined },
            ].filter((i) => i.value)}
          />
        </SectionCard>
      </TabsContent>
      {extensionTabs.map(({ value, content }) => (
        <TabsContent key={value} value={value} className="p-0">
          {content}
        </TabsContent>
      ))}
      <VariantEditSheet target={editing} onClose={() => setEditing(null)} onSaved={written} />
      <VariantDeleteDialog target={deleting} onClose={() => setDeleting(null)} onDeleted={written} />
      <FileSheet target={editingFile} onClose={() => setEditingFile(null)} onSaved={written} />
    </Tabs>,
  );
}

function RecipeCard({
  recipe,
  modelResource,
  origin,
  nodes,
  gpus,
  onDeploy,
  onEdit,
  onDelete,
}: {
  recipe: Recipe;
  modelResource: CatalogModelResource;
  origin?: ReturnType<typeof recipeOrigin>;
  nodes?: Node[];
  gpus?: GPUSpec[];
  onDeploy?: () => void;
  onEdit?: () => void;
  onDelete?: () => void;
}) {
  const t = useT();
  const v = recipe.summary;
  const fit = fitness(v, nodes, gpus);
  const docs = httpLink(v.link);
  const variantContext = {
    resourceType: "catalog-variant",
    resourceKey: JSON.stringify([modelResource.catalog, modelResource.model.name, v.id, v.version, v.digest]),
    resource: { ...modelResource, variant: v } satisfies CatalogVariantResource,
  };
  const extensionBadges = useResourcePresentations(variantContext, "resource.badges", true);
  const extensionActions = useResourcePresentations(variantContext, "collection.card.actions", true);
  const [open, setOpen] = useState(false);
  return <>
    <SectionCard
      className="fleet-recipe-card"
      headerDivider={false}
      padded={false}
      icon={<Layers aria-hidden className="fleet-recipe-icon" />}
      title={<span className="fleet-recipe-title">
        <Button variant="link" size="sm" className="fleet-recipe-name" title={v.id}
          aria-haspopup="dialog" onClick={() => setOpen(true)}>
          <span className="truncate">{v.id}</span>
          <ChevronRight aria-hidden className="size-3.5" />
        </Button>
        <span className="text-xs font-normal text-muted-foreground">v{v.version}</span>
        <span className="fleet-recipe-engine">
          <Badge variant="outline">{v.engine}</Badge>
          {recipe.facts.precision && <Badge variant="outline" title={t("recipe.precision")}>{recipe.facts.precision}</Badge>}
          {recipe.facts.quant && <Badge variant="outline" title={t("recipe.quant")}>{recipe.facts.quant}</Badge>}
        </span>
        {v.default && <Badge variant="secondary">{t("model.default")}</Badge>}
        {v.deprecated && (
          <Badge variant="warning" title={typeof v.deprecated === "string" ? v.deprecated : undefined}>
            {t("catalog.deprecated")}
          </Badge>
        )}
        {origin && <Badge variant="outline">{t(`recipe.${origin}`)}</Badge>}
        {extensionBadges.map(({ content }) => content)}
      </span>}
      actions={(onDeploy || onEdit) && <>
        {onDeploy && <Button size="sm" onClick={onDeploy}>{t("model.deploy")}</Button>}
        {onEdit && onDelete && (
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label={t("common:table.actions")} />}>
              <MoreHorizontal className="size-4" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={onEdit}>{t("common:actions.edit")}</DropdownMenuItem>
              <DropdownMenuItem variant="destructive" onClick={onDelete}>{t("common:actions.delete")}</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </>}
      contentClassName="fleet-recipe-body"
    >
      <RecipeParameters recipe={recipe} />
      <RecipeSummaryExtensions model={modelResource} summary={v} compact />
      {docs && <a href={docs} target="_blank" rel="noreferrer" className="text-primary hover:underline">{t("model.docs")}</a>}
      <div className="fleet-recipe-meta">
        <RecipeBuild recipe={recipe} />
        <div className="fleet-recipe-bottom">
          <div className="fleet-recipe-status">
            <span className={cn("fleet-recipe-fit", fit && (fit.ok ? "text-success" : "text-warning"))}>
              {fit ? t(fit.ok ? "model.fitOk" : "model.fitBad", { n: fit.matching, needed: fit.needed }) : t("model.fitUnknown")}
            </span>
            {recipe.deployments != null && <span title={t("recipe.deployed")}>{t("recipe.inUse", { n: recipe.deployments })}</span>}
          </div>
          {extensionActions.length > 0 && (
            <footer className="flex flex-wrap items-center justify-end gap-2 empty:hidden">
              {extensionActions.map(({ content }) => content)}
            </footer>
          )}
        </div>
      </div>
    </SectionCard>
    {open && <RecipeDetails recipe={recipe} model={modelResource} onClose={() => setOpen(false)} />}
  </>;
}
