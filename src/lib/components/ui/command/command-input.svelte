<script lang="ts">
	import { Command as CommandPrimitive } from "bits-ui";
	import SearchIcon from "@lucide/svelte/icons/search";
	import { cn } from "$lib/utils/shadcn.js";

	let {
		ref = $bindable(null),
		class: className,
		value = $bindable(""),
		...restProps
	}: CommandPrimitive.InputProps = $props();
</script>

<!--
  The wrapper was `h-9` while the input inside was `h-10`, so the field was clipped to 36px — below
  the 48px minimum touch target and visibly cramped. The wrapper now drives the height and the input
  fills it, at 48px on touch and 44px from `sm:` upward.
-->
<div
	class="flex h-12 items-center gap-2 border-b ps-3 pe-8 sm:h-11"
	data-slot="command-input-wrapper"
>
	<SearchIcon class="size-4 shrink-0 opacity-50" />
	<CommandPrimitive.Input
		data-slot="command-input"
		class={cn(
			"placeholder:text-muted-foreground flex h-full w-full rounded-md bg-transparent text-sm outline-hidden disabled:cursor-not-allowed disabled:opacity-50",
			className
		)}
		bind:ref
		{...restProps}
		bind:value
	/>
</div>
