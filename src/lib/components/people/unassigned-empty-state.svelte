<script lang="ts">
  import { Button } from "$lib/components/ui/button";
  import UserRound from "@lucide/svelte/icons/user-round";
  import PeopleEmptyState from "./people-empty-state.svelte";

  let {
    onboarding,
    onAddClass,
  }: {
    onboarding: boolean;
    onAddClass?: () => void;
  } = $props();

  const description = $derived(
    onboarding
      ? "Finish setup to unlock chat and files. Pick the classes and subjects you teach to get access to their rosters, chat and files."
      : "The rest of the app needs a class, section and subject assignment."
  );
</script>

<PeopleEmptyState title="No class assigned yet" {description}>
  {#snippet icon()}
    <UserRound class="size-5" />
  {/snippet}
  {#snippet action()}
    <!--
      `onAddClass` is only supplied when `canSelfAssign` passes, so its presence is the permission
      check. There used to be an `enabled` prop here reflecting a settings toggle; that toggle gated
      the only path a teacher had to their first assignment and defaulted to off, so it is gone and
      claiming is now the normal route.
    -->
    {#if onAddClass}
      <Button onclick={onAddClass}>Add class</Button>
    {:else}
      <p class="text-xs text-muted-foreground">
        Ask an administrator to assign you to a class.
      </p>
    {/if}
  {/snippet}
</PeopleEmptyState>
