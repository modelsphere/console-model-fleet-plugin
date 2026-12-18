import type { MemberRecipe } from "./api";
import { recipeInfo, type Recipe, type WizardModel } from "./creation";
import { hostResourceExtensions } from "./inferences/extensions/host";

type Props = { member: MemberRecipe; compact?: boolean } | { model: WizardModel; recipe: Recipe; compact?: boolean };

export function RecipeBadges(props: Props) {
  const Surface = hostResourceExtensions()?.ResourceExtensionSurface;
  if (!Surface) return null;
  const resource = "member" in props ? { ...props.member, compact: props.compact } : {
    catalog: props.model.catalog, model: props.model.name, variant: props.recipe.id, version: props.recipe.version,
    ...recipeInfo(props.model, props.recipe), compact: props.compact,
  };
  return <Surface resourceType="inference-recipe" placement="resource.badges" resource={resource}
    resourceKey={JSON.stringify([resource.catalog, resource.model, resource.variant, resource.version])} />;
}
