<script lang="ts">
  import { run } from 'svelte/legacy';

  import { browser } from '$app/env';
  import { popovers } from '$lib/components/popover/popover';
  import { CLOSE_POPOVER } from '$lib/data/events';
  import { clickOutside } from '$lib/functions/use-click-outside';
  import type { Instance, Placement } from '@popperjs/core';
  import flip from '@popperjs/core/lib/modifiers/flip';
  import offset from '@popperjs/core/lib/modifiers/offset';
  import { createPopper } from '@popperjs/core/lib/popper-lite';
  import { createEventDispatcher, tick } from 'svelte';

  interface Props {
    contentText?: string;
    containerStyles?: string;
    innerContainerStyles?: string;
    contentStyles?: string;
    eventType?: string;
    fallbackPlacements?: any;
    placement?: Placement;
    singlePopover?: boolean;
    xOffset?: number;
    yOffset?: number;
    icon?: import('svelte').Snippet;
    children?: import('svelte').Snippet;
    content?: import('svelte').Snippet;
  }

  let {
    contentText = '',
    containerStyles = '',
    innerContainerStyles = '',
    contentStyles = 'padding: 0',
    eventType = 'click',
    fallbackPlacements = ['left', 'bottom', 'right'],
    placement = 'top',
    singlePopover = true,
    xOffset = 0,
    yOffset = 10,
    icon,
    children,
    content
  }: Props = $props();

  const dispatch = createEventDispatcher<{
    open: void;
  }>();

  let contentElement = $state<HTMLElement>()!;
  let iconElement = $state<HTMLElement>()!;
  let popoverElement = $state<HTMLElement>()!;

  let id = $state<symbol>()!;
  let instance: Instance;
  let isOpen = $state(false);

  run(() => {
    if (browser) {
      id = Symbol('popover');
    }
  });
  run(() => {
    if (isOpen && singlePopover && !$popovers.includes(id)) {
      isOpen = false;
    }
  });

  export async function toggleOpen(referenceElement?: HTMLElement | Event) {
    if (isOpen) {
      popovers.remove(id);
    } else if (singlePopover) {
      popovers.replace(id);
    } else {
      popovers.add(id);
    }

    isOpen = !isOpen;
    await tick();

    if (isOpen && instance) {
      instance.state.elements.reference = getTargetElement(referenceElement);
      instance.state.elements.popper = popoverElement;
      await instance.update().catch(() => {
        // no-op
      });
      await tick();
      dispatch('open');
    } else if (isOpen) {
      instance = createPopper(getTargetElement(referenceElement), popoverElement, {
        placement,
        modifiers: [
          flip,
          {
            name: 'flip',
            options: {
              fallbackPlacements
            }
          },
          offset,
          {
            name: 'offset',
            options: {
              offset: [xOffset, yOffset]
            }
          }
        ]
      });

      await tick();
      dispatch('open');
    }
  }

  function conditionalClickHandlerAndClass(node: HTMLElement, conditionFulfilled: boolean) {
    if (conditionFulfilled) {
      node.classList.add('cursor-pointer');
      if (eventType === 'click') {
        node.addEventListener('click', toggleOpen, false);
      } else {
        node.addEventListener('pointerenter', toggleOpen, false);
        node.addEventListener('pointerleave', toggleOpen, false);
      }
    } else {
      node.classList.remove('cursor-pointer');
      if (eventType === 'click') {
        node.removeEventListener('click', toggleOpen, false);
      } else {
        node.removeEventListener('pointerenter', toggleOpen, false);
        node.removeEventListener('pointerleave', toggleOpen, false);
      }
    }

    return {
      destroy() {
        if (eventType === 'click') {
          node.removeEventListener('click', toggleOpen, false);
        } else {
          node.removeEventListener('pointerenter', toggleOpen, false);
          node.removeEventListener('pointerleave', toggleOpen, false);
        }
      }
    };
  }

  function externalClose(node: HTMLElement) {
    node.addEventListener(CLOSE_POPOVER, toggleOpen, false);

    return {
      destroy() {
        node.removeEventListener(CLOSE_POPOVER, toggleOpen, false);
      }
    };
  }

  function getTargetElement(referenceElement?: HTMLElement | Event) {
    let targetElement;

    if (referenceElement instanceof HTMLElement) {
      targetElement = referenceElement;
    } else {
      targetElement = icon ? iconElement : contentElement;
    }

    return targetElement;
  }
</script>

<div data-popover class="flex items-center" style={containerStyles}>
  <div
    style={innerContainerStyles}
    use:conditionalClickHandlerAndClass={!icon}
    bind:this={contentElement}
  >
    {@render children?.()}
  </div>
  <div use:conditionalClickHandlerAndClass={!!icon} bind:this={iconElement}>
    {@render icon?.()}
  </div>
</div>

{#if isOpen}
  <div
    data-popover
    class="max-w-60vw absolute z-10 rounded bg-[#333] text-sm font-bold text-white md:max-w-lg"
    class:whitespace-pre-wrap={contentText}
    bind:this={popoverElement}
  >
    <div
      style={contentStyles}
      use:externalClose
      use:clickOutside={({ target }) => {
        if (!(target instanceof Element && target.closest('[data-popover]'))) {
          toggleOpen();
        }
      }}
    >
      {contentText}
      {@render content?.()}
    </div>
  </div>
{/if}
