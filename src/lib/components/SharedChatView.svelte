<script lang="ts">
  import ChatHeader from "$lib/components/chat-header.svelte";
  import Chat from "$lib/components/chat.svelte";
  import ArtifactViewer from "$lib/components/workspace/ArtifactViewer.svelte";
  import WorkspacePaneGroup from "$lib/components/workspace/WorkspacePaneGroup.svelte";
  import ArtifactsFab from "$lib/components/artifacts-fab.svelte";

  import * as Select from "$lib/components/ui/select";
  import { Input } from "$lib/components/ui/input";
  import { Button } from "$lib/components/ui/button";
  import { ChatContext } from "$lib/context/chat-context.svelte.js";
  import { FilesContext } from "$lib/context/file-context.svelte";
  import { onMount } from "svelte";

  import { SelectedClass } from "$lib/context/sync.svelte";
  import { useInspector } from "$lib/context/inspector-context.svelte";
  import EyeIcon from "@lucide/svelte/icons/eye";
  import EyeOffIcon from "@lucide/svelte/icons/eye-off";
  import type { AuthUser } from "$lib/types/auth-types";
  import type { ChatThread, xUIMessage } from "$lib/types/chat-types";
  import type { Artifact } from "$lib/types/workspace-types";

  let {
    user,
    messages = [],
    chatData = undefined,
    chatId = undefined,
    fileKeys = [],
    examTypeId = null,
  } = $props<{
    user: AuthUser;
    messages?: xUIMessage[];
    chatData?: ChatThread;
    chatId?: string;
    fileKeys?: string[];
    examTypeId?: number | null;
  }>();
  let value = $state<string | undefined>();
  let showPassword = $state(false);
  const selectedClass = SelectedClass.fromContext();
  const inspector = useInspector();

  // svelte-ignore state_referenced_locally
  const chatContext = new ChatContext({
    initialMessages: messages,
    chatData,
    chatId,
    selectedClass,
  });

  chatContext.setContext();
  const chat = $derived(ChatContext.fromContext());

  $effect(() => {
    chat.threadData.setExamTypeId(examTypeId ?? null);
  });

  const chatArtifacts = $derived<Artifact[]>(
    (() => {
      // Only data-generatePDF artifacts are surfaced from the main chat
      // stream. Document streaming artifacts are managed by the workspace
      // panel's separate Chat instance (see ArtifactViewer).
      const parts = chat.messages
        .flatMap((m) => m.parts ?? [])
        .filter((p: any) => p.type === "data-generatePDF");
      const latestById = new Map<string, any>();
      for (const raw of parts) {
        const p = raw as any;
        const data = p.data ?? {};
        const id = data.id ?? p.id;
        if (id) latestById.set(id, p);
      }
      return Array.from(latestById.values()).map((p: any) => {
        const data = p.data ?? {};
        const title = data.title ?? "untitled";
        const url: string | undefined =
          (typeof data.data === "string" ? data.data : undefined) ?? data.previewUrl;
        return {
          id: data.id ?? p.id,
          title,
          kind: "pdf" as const,
          content: undefined,
          url,
          saveUrl: url,
          status: data.status
        };
      });
    })(),
  );

  $effect(() => {
    inspector.setChatArtifacts(chatArtifacts);
    // console.log('[SharedChatView] chatArtifacts updated', { count: chatArtifacts.length, artifacts: chatArtifacts.map((a) => ({ id: a.id, status: a.status, contentLength: a.content?.length })) });
  });

  $effect(() => {
    const filesContext = FilesContext.fromContext();
    if (filesContext.references.length > 0) {
      chatContext.fileReferences = [...filesContext.references];
      // Not clearing — ChatComposer's submit handler clears file.references
      // after the message is sent so the pill row resets properly.
    }
  });

  $effect(() => {
    if (fileKeys.length > 0) {
      const refs = fileKeys.map((raw: string) => {
        let key = raw;
        let name = raw.split("/").pop() ?? raw;
        let mimeType: string | undefined;
        let contentHash: string | undefined;
        let fileId: string | undefined;
        try {
          const decoded = JSON.parse(atob(raw));
          if (decoded && typeof decoded === "object") {
            key = decoded.k ?? key;
            name = decoded.n ?? name;
            mimeType = decoded.m;
            contentHash = decoded.c;
            fileId = decoded.d;
          }
        } catch {}
        return { key, name, type: "file" as const, mimeType, contentHash, fileId };
      });
      const filesContext = FilesContext.fromContext();
      for (const ref of refs) {
        filesContext.addReference(ref);
      }
    }
  });

  $effect(() => {
    function onOpen(e: Event) {
      const detail = (e as CustomEvent).detail as { artifactId: string };
      inspector.openChatArtifact(detail.artifactId);
    }
    window.addEventListener("chat:openArtifact", onOpen);
    return () => window.removeEventListener("chat:openArtifact", onOpen);
  });

</script>

<!-- Chat Stage: inspector + workspace pane are mounted here so that
     ArtifactViewer (inside WorkspaceSidebar) inherits ChatContext set by
     this component. WorkspacePaneGroup handles both desktop (resizable
     pane) and mobile (full-screen slide-over) layouts. -->
<WorkspacePaneGroup>
  <ChatHeader {user} />
  <ArtifactsFab count={chatArtifacts.length} threadId={chat.chatData?.threadId ?? null} />
  <Chat class="border-none" readonly={false} {user} />

</WorkspacePaneGroup>
