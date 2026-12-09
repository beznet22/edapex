<script lang="ts">
  import favicon from "$lib/assets/favicon.svg";
  import AppSidebar from "$lib/components/app-sidebar.svelte";
  import * as Sidebar from "$lib/components/ui/sidebar";
  import { ChatHistory } from "$lib/context/chat-history.svelte.js";
  import { FilesContext } from "$lib/context/file-context.svelte.js";
  import { UserContext } from "$lib/context/user-context.svelte";
  import { SelectedModel, SelectedClass, PotluckAlwaysDonate, ResolvedModelHolder, AvailableModelsHolder } from "$lib/context/sync.svelte";
  import { ImageContext } from "$lib/context/image.context.svelte";
  import { useAI } from "$lib/context/ai-context.svelte";
  import { IsMobile } from "$lib/hooks/is-mobile.svelte.js";
  import { page } from "$app/state";
  import InspectorProvider from "$lib/components/workspace/InspectorProvider.svelte";
  import WorkspacePaneGroup from "$lib/components/workspace/WorkspacePaneGroup.svelte";
  import ChangePasswordDialog from "$lib/components/change-password-dialog.svelte";
  import type { LayoutData } from "./$types.js";

  let { data, children } = $props<{
    data: LayoutData;
    children: any;
  }>();

  let sidebarOpen = $state(!data.sidebarCollapsed);

  /** Opens the forced password change; it closes itself once a password is set. */
  let mustChangePassword = $state(true);

  let {
    user,
    classes,
    students,
    assignedSection,
    chats,
    modelId,
    resolvedModel,
    availableModels,
    hiddenIds,
    enabledIds,
    selectedClassRaw,
    uploads,
    sidebarCollapsed,
    // svelte-ignore state_referenced_locally
  } = data;

  const chatHistory = new ChatHistory(chats);
  chatHistory.setContext();

  const selectedChatModel = new SelectedModel(modelId!);
  selectedChatModel.setContext();

  const resolvedModelHolder = new ResolvedModelHolder(resolvedModel ?? null);
  resolvedModelHolder.setContext();

  const availableModelsHolder = new AvailableModelsHolder(
    availableModels ?? [],
    hiddenIds ?? [],
    enabledIds ?? []
  );
  availableModelsHolder.setContext();

  const selectedClass = new SelectedClass(selectedClassRaw || "");
  selectedClass.setContext();

  const alwaysDonate = new PotluckAlwaysDonate(data.potluckAlwaysDonate || "");
  alwaysDonate.setContext();

  $effect(() => {
    chatHistory.rehydrate(data.chats);
  });

  $effect(() => {
    selectedClass.rehydrate(data.selectedClassRaw || "");
  });

  const appContext = new UserContext(
    user,
    classes,
    students ?? undefined,
    assignedSection,
  );
  appContext.setContext();

  const filesContext = new FilesContext(data.uploads, selectedClass, true);
  filesContext.setContext();

  const imageContext = new ImageContext();
  imageContext.setContext();

  const ai = useAI();
  $effect(() => {
    ai.sync(data);
  });

  $effect(() => {
    appContext.rehydrate(data.user, data.classes, data.assignedSection);
  });

  $effect(() => {
    filesContext.rehydrate(data.uploads);
  });

  // Chat pages render <SharedChatView>, which carries its own
  // <WorkspacePaneGroup><WorkspaceSidebar /></WorkspacePaneGroup> so
  // ArtifactViewer inside WorkspaceSidebar can resolve useChat(). Filestore
  // and any other non-chat routes in this group get the layout-level
  // WorkspacePaneGroup/WorkspaceSidebar (no chat access needed there).
  let isChatRoute = $derived(
    page.url.pathname === '/' ||
      page.url.pathname.startsWith('/chat')
  );
</script>

<svelte:head>
  <meta
    name="description"
    content="Edapex AI - Your AI Assistant for Education"
  />
  <title>Edapex AI</title>
  <link rel="icon" href={favicon} />
</svelte:head>

<Sidebar.Provider bind:open={sidebarOpen}>
  <AppSidebar user={data.user ?? undefined} isUnassigned={data.isUnassigned ?? false} />
  <Sidebar.Inset
    class={isChatRoute ? "min-h-0 overflow-hidden" : "min-h-0 overflow-y-auto"}
  >
    <InspectorProvider>
      {#if isChatRoute}
        {@render children()}
      {:else}
        <WorkspacePaneGroup>
          {@render children()}
        </WorkspacePaneGroup>
      {/if}
    </InspectorProvider>
  </Sidebar.Inset>
</Sidebar.Provider>

<!--
  A staff login created with a password somebody else chose must be replaced before the app is
  usable. Mounted here because this layout wraps every authenticated screen, so there is no route a
  person can reach without passing it. The dialog blocks its own dismissal while `required`.

  **Scoped to staff deliberately.** `is_registered = 0` is a legacy value that predates this feature:
  it is also set on hundreds of parent and student logins, and this layout has no role gate, so
  gating on the flag alone would have blocked 486 parents and 859 students behind an unclosable
  modal. The rule this expresses is narrow — "an admin created or reset *this staff member's*
  password" — so `staffId` is part of the condition. `is_admin`/role checks would be the wrong
  instrument: a manager can be forced to change a password exactly like a teacher.
-->
{#if data.user?.isRegistered === 0 && data.user?.staffId}
  <ChangePasswordDialog bind:open={mustChangePassword} required />
{/if}
