<script module lang="ts">
  export type FormSuccessData = {
    success: true;
  };
  export type FormFailureData = {
    success: false;
    message: string;
    email?: string;
  };
  export type FormData = FormSuccessData | FormFailureData;

  export type AuthFormProps = {
    form?: FormData;
    submitButton: Snippet<[{ pending: boolean; success: boolean }]>;
    children: Snippet;
  };
</script>

<script lang="ts">
  import { login, signup } from "$lib/api/auth.remote";
  import { Input } from "$lib/components/ui/input";
  import { Label } from "$lib/components/ui/label";
  import { page } from "$app/state";
  import Mail from "@lucide/svelte/icons/mail";
  import Lock from "@lucide/svelte/icons/lock";
  import CircleAlert from "@lucide/svelte/icons/circle-alert";
  import type { Snippet } from "svelte";

  let { form, submitButton, children }: AuthFormProps = $props();

  const isSignup = $derived(page.params.authType === "signup");
  const auth = $derived(isSignup ? signup : login);

  /**
   * Issues that belong to the form rather than a single field.
   *
   * A failed sign-in is reported by the server as one of these (see `login` in
   * `auth.remote.ts`): it is not a validation problem with the email box or the password box, so
   * pinning it under either field would point the person at the wrong thing.
   */
  /**
   * Root-level issues only — `allIssues()` returns every issue flattened, including the per-field
   * ones already rendered under their inputs. Filtering on an empty path keeps this banner to the
   * messages that belong to no single field, so a bad password is not shown twice.
   */
  const formIssues = $derived(
    (auth.fields.allIssues?.() ?? []).filter((issue) => (issue.path?.length ?? 0) === 0)
  );

  /**
   * Mirror the server's reason into the browser console.
   *
   * Support gets a real message to read from a screenshot instead of "Internal Error", and this is
   * the only place the client learns why the sign-in failed. `console.error`, not `warn`: a refused
   * sign-in is something someone will be asked to investigate.
   */
  $effect(() => {
    for (const issue of formIssues) {
      console.error("[signin]", issue.message);
    }
  });
</script>

<form {...auth} class="flex flex-col gap-5 px-4 sm:px-10">
  {#if formIssues.length > 0}
    <!--
      One banner above both fields, announced to screen readers. `role="alert"` rather than
      `aria-live` on the text: the element is added on failure, so it must be announced when it
      appears, not when its contents change.
    -->
    <div
      role="alert"
      class="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive"
    >
      <CircleAlert class="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <p class="text-pretty">{formIssues[0].message}</p>
    </div>
  {/if}
  <div class="flex flex-col gap-2">
    <Label for="email" class="text-xs font-bold uppercase tracking-widest text-muted-foreground/80 ml-1">
      Email Address
    </Label>
    <div class="relative group">
      <div class="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground/50 transition-colors group-focus-within:text-primary">
        <Mail class="size-4" />
      </div>
      <Input
        {...auth.fields.email.as("email")}
        autocomplete="email"
        inputmode="email"
        autocapitalize="none"
        spellcheck="false"
        placeholder="name@example.com"
        class="pl-9 h-11 bg-muted/30 border-muted-foreground/10 focus:bg-background transition-all"
      />
    </div>
    {#each auth.fields.email.issues() ?? [] as issue}
      <p class="text-[10px] font-medium text-destructive mt-1 ml-1 animate-in fade-in slide-in-from-top-1">{issue.message}</p>
    {/each}
  </div>

  <div class="flex flex-col gap-2">
    <div class="flex items-center justify-between ml-1">
      <Label for="password" class="text-xs font-bold uppercase tracking-widest text-muted-foreground/80">
        Password
      </Label>
      {#if !isSignup}
        <a
          href="/forgot-password"
          class="text-[10px] font-bold uppercase tracking-widest text-primary/80 hover:text-primary transition-colors"
        >
          Forgot password?
        </a>
      {/if}
    </div>
    <div class="relative group">
      <div class="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground/50 transition-colors group-focus-within:text-primary">
        <Lock class="size-4" />
      </div>
      <Input
        {...auth.fields.password.as("password")}
        type="password"
        autocomplete={isSignup ? "new-password" : "current-password"}
        placeholder="••••••••"
        class="pl-9 h-11 bg-muted/30 border-muted-foreground/10 focus:bg-background transition-all"
      />
    </div>
    {#each auth.fields.password.issues() ?? [] as issue}
      <p class="text-[10px] font-medium text-destructive mt-1 ml-1 animate-in fade-in slide-in-from-top-1">{issue.message}</p>
    {/each}
  </div>

  <div class="mt-2">
    {@render submitButton({ pending: !!auth.pending, success: !!form?.success })}
  </div>

  {@render children()}
</form>
