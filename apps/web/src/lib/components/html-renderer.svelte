<script lang="ts">
  import { untrack, createEventDispatcher } from 'svelte';

  let { html }: { html: string } = $props();

  const dispatch = createEventDispatcher<{
    load: void;
  }>();

  $effect(() => {
    void html;
    untrack(() => dispatch('load'));
  });
</script>

{@html html}
