<script lang="ts">
  import { run, nonpassive } from 'svelte/legacy';

  import { browser } from '$app/env';
  import {
    nextChapter$,
    sectionList$,
    sectionProgress$,
    type SectionWithProgress
  } from '$lib/components/book-reader/book-toc/book-toc';
  import HtmlRenderer from '$lib/components/html-renderer.svelte';
  import type { BooksDbBookmarkData } from '$lib/data/database/books-db/versions/books-db';
  import { isStoredFont } from '$lib/data/fonts';
  import { FuriganaStyle } from '$lib/data/furigana-style';
  import { logger } from '$lib/data/logger';
  import {
    customReadingPointEnabled$,
    disableWheelNavigation$,
    skipKeyDownListener$,
    userFonts$
  } from '$lib/data/store';
  import type { TextMarginMode } from '$lib/data/text-margin-mode';
  import { prependValue } from '$lib/functions/file-loaders/epub/generate-epub-html';
  import { getReferencePoints } from '$lib/functions/range-util';
  import { getExternalTargetElement } from '$lib/functions/utils';
  import { faBookmark, faSpinner } from '@fortawesome/free-solid-svg-icons';
  import {
    animationFrameScheduler,
    combineLatest,
    debounce,
    debounceTime,
    distinctUntilChanged,
    EMPTY,
    filter,
    fromEvent,
    map,
    observeOn,
    skip,
    Subject,
    switchMap,
    take,
    takeUntil,
    timer
  } from 'rxjs';
  import { createEventDispatcher, onDestroy, onMount } from 'svelte';
  import Fa from 'svelte-fa';
  import type { AutoScroller, BookmarkManager, PageManager } from '../types';
  import { AutoScrollerContinuous } from './auto-scroller-continuous';
  import { BookmarkManagerContinuous, type BookmarkPosData } from './bookmark-manager-continuous';
  import { CharacterStatsCalculator } from './character-stats-calculator';
  import { horizontalMouseWheel } from './horizontal-mouse-wheel';
  import { PageManagerContinuous } from './page-manager-continuous';

  interface Props {
    htmlContent: string;
    width: number;
    height: number;
    verticalMode: boolean;
    fontFeatureSettings: string;
    verticalTextOrientation: string;
    prioritizeReaderStyles: boolean;
    enableTextJustification: boolean;
    enableTextWrapPretty: boolean;
    fontColor: string;
    backgroundColor: string;
    hintFuriganaFontColor: string;
    hintFuriganaShadowColor: string;
    fontFamilyGroupOne: string;
    fontFamilyGroupTwo: string;
    fontWeight: number | null;
    fontSize: number;
    lineHeight: number;
    textIndentation: number;
    textMarginMode: TextMarginMode;
    textMarginValue: number;
    hideSpoilerImage: boolean;
    hideFurigana: boolean;
    furiganaStyle: FuriganaStyle;
    secondDimensionMaxValue: number;
    firstDimensionMargin: number;
    autoPositionOnResize: boolean;
    autoBookmark: boolean;
    autoBookmarkTime: number;
    loadingState: boolean;
    multiplier: number;
    bookmarkData: Promise<BooksDbBookmarkData | undefined>;
    exploredCharCount: number;
    bookCharCount: number;
    autoScroller: AutoScroller | undefined;
    bookmarkManager: BookmarkManager | undefined;
    pageManager: PageManager | undefined;
    customReadingPoint: number;
    customReadingPointLeft: number;
    customReadingPointTop: number;
    customReadingPointScrollOffset: number;
  }

  let {
    htmlContent,
    width,
    height,
    verticalMode,
    fontFeatureSettings,
    verticalTextOrientation,
    prioritizeReaderStyles,
    enableTextJustification,
    enableTextWrapPretty,
    fontColor,
    backgroundColor,
    hintFuriganaFontColor,
    hintFuriganaShadowColor,
    fontFamilyGroupOne,
    fontFamilyGroupTwo,
    fontWeight,
    fontSize,
    lineHeight,
    textIndentation,
    textMarginMode,
    textMarginValue,
    hideSpoilerImage,
    hideFurigana,
    furiganaStyle,
    secondDimensionMaxValue,
    firstDimensionMargin,
    autoPositionOnResize,
    autoBookmark,
    autoBookmarkTime,
    loadingState,
    multiplier,
    bookmarkData,
    exploredCharCount = $bindable(),
    bookCharCount = $bindable(),
    autoScroller = $bindable(),
    bookmarkManager = $bindable(),
    pageManager = $bindable(),
    customReadingPoint,
    customReadingPointLeft = $bindable(),
    customReadingPointTop = $bindable(),
    customReadingPointScrollOffset = $bindable()
  }: Props = $props();

  const dispatch = createEventDispatcher<{
    bookmark: void;
    contentChange: HTMLElement;
    trackerPause: void;
  }>();

  let allowDisplay = $state(false);

  let contentEl: HTMLElement | undefined = $state();

  let calculator: CharacterStatsCalculator | undefined = $state();

  let contentReadyEvent = $state({});

  let autoScrollerConcrete: AutoScrollerContinuous | undefined = $state();

  let bookmarkManagerConcrete: BookmarkManagerContinuous | undefined = $state();

  let pageManagerConcrete: PageManagerContinuous | undefined = $state();

  let bookmarkPos: BookmarkPosData | undefined = $state();

  let scrollWhenReady: boolean = $state(false);

  let prevIntendedCharCount = 0;

  let isResizeScroll = $state(false);

  const baseAdjustment = window.matchMedia('(min-width: 640px)').matches ? '0.5rem' : '0.25rem';
  let bookmarkAdjustment = $state(baseAdjustment);

  let fontLoadingAdded = false;

  const scrollFn = browser
    ? horizontalMouseWheel(4, document.documentElement, requestAnimationFrame)
    : () => 0;

  const width$ = new Subject<number>();

  const height$ = new Subject<number>();

  const destroy$ = new Subject<void>();

  const sectionToElement = new Map<string, HTMLElement>();

  const sectionData = new Map<string, SectionWithProgress>();

  let scrollAdjustment = 0;

  let willNavigate = false;

  /** Experimental Code - May be removed any time without warning */
  onMount(() => document.addEventListener('ttu-action', handleAction, false));

  function handleAction({ detail }: any) {
    if (!detail.type) {
      return;
    }

    if (detail.type === 'cue') {
      const { scroll, rect } = needScroll(detail.selector, detail.scrollMode);

      if (!scroll) {
        return;
      }

      willNavigate = true;

      if (verticalMode) {
        window.scrollBy({
          left: -(
            window.innerWidth -
            rect.right -
            (firstDimensionMargin || 0) -
            customReadingPointScrollOffset -
            (!customReadingPointScrollOffset ||
            (customReadingPointScrollOffset && scrollAdjustment > customReadingPointScrollOffset)
              ? scrollAdjustment
              : 0)
          ),
          top: 0,
          behavior: detail.scrollBehavior || 'instant'
        });
      } else {
        window.scrollBy({
          left: 0,
          top:
            rect.top -
            (firstDimensionMargin || 0) -
            customReadingPointScrollOffset -
            (!customReadingPointScrollOffset ||
            (customReadingPointScrollOffset && scrollAdjustment > customReadingPointScrollOffset)
              ? scrollAdjustment
              : 0),
          behavior: detail.scrollBehavior || 'instant'
        });
      }
    } else if (
      detail.type === 'pauseTracker' &&
      needScroll(detail.selector, detail.scrollMode).scroll
    ) {
      dispatch('trackerPause');
    }
  }

  function needScroll(selector: string, scrollMode: string) {
    const targetElement = getExternalTargetElement(document, selector, !verticalMode);

    if (!targetElement || !contentEl) {
      return { scroll: false, rect: { top: 0, right: 0, bottom: 0, left: 0 } };
    }

    const rect = targetElement.getBoundingClientRect();

    if (!scrollMode || scrollMode === 'Always') {
      return { scroll: true, rect };
    }

    const footerElement = verticalMode ? null : document.getElementById('ttu-page-footer');
    const {
      elTopReferencePoint,
      elLeftReferencePoint,
      elBottomReferencePoint,
      elRightReferencePoint
    } = getReferencePoints(
      window,
      contentEl,
      verticalMode,
      firstDimensionMargin,
      !verticalMode && footerElement
        ? Number.parseFloat(getComputedStyle(footerElement).height.replace('px', ''))
        : 0
    );

    if (verticalMode) {
      return {
        scroll: rect.left <= elLeftReferencePoint || rect.right >= elRightReferencePoint,
        rect
      };
    }

    return {
      scroll: rect.top <= elTopReferencePoint || rect.bottom >= elBottomReferencePoint,
      rect
    };
  }
  /** Experimental Code - May be removed any time without warning */

  onDestroy(() => {
    document.removeEventListener('ttu-action', handleAction, false);

    destroy$.next();
    destroy$.complete();
  });

  onMount(() => {
    const scroller = new AutoScrollerContinuous(multiplier, verticalMode, destroy$, document);
    autoScrollerConcrete = scroller;
    autoScroller = scroller;
  });

  combineLatest([width$, height$])
    .pipe(
      filter(() => autoPositionOnResize),
      skip(1),
      map(([w, h]) => (verticalMode ? h : w)),
      distinctUntilChanged(),
      debounceTime(10),
      observeOn(animationFrameScheduler),
      takeUntil(destroy$)
    )
    .subscribe(() => {
      if (!calculator || !pageManagerConcrete) return;

      const scrollPos =
        calculator.getScrollPosByCharCount(prevIntendedCharCount) +
        (verticalMode ? customReadingPointScrollOffset : -customReadingPointScrollOffset);
      isResizeScroll = true;
      pageManagerConcrete.scrollTo(scrollPos);
    });

  function updateCustomReadingPointPosition() {
    if (!$customReadingPointEnabled$ || !contentEl) {
      return;
    }

    const {
      elLeftReferencePoint,
      elTopReferencePoint,
      elRightReferencePoint,
      elBottomReferencePoint,
      firstDimensionMargin: firstDimensionMarginValue,
      pointGap
    } = getReferencePoints(window, contentEl, verticalMode, firstDimensionMargin);

    if (verticalMode) {
      customReadingPointTop = elTopReferencePoint;
      customReadingPointLeft = Math.min(
        Math.max(
          firstDimensionMarginValue +
            (elRightReferencePoint - elLeftReferencePoint) * (customReadingPoint / 100) -
            2,
          elLeftReferencePoint + pointGap
        ),
        elRightReferencePoint - 2
      );
      customReadingPointScrollOffset =
        window.innerWidth - firstDimensionMarginValue - customReadingPointLeft;

      return;
    }

    customReadingPointTop = Math.min(
      Math.max(
        firstDimensionMarginValue +
          (elBottomReferencePoint - elTopReferencePoint) * (customReadingPoint / 100),
        firstDimensionMarginValue
      ),
      elBottomReferencePoint - pointGap * 1.5
    );
    customReadingPointLeft = elLeftReferencePoint;
    customReadingPointScrollOffset = customReadingPointTop - firstDimensionMarginValue;
  }

  function onContentDisplayChange(_calculator: CharacterStatsCalculator) {
    _calculator.updateParagraphPos();
    updateCustomReadingPointPosition();
    exploredCharCount = _calculator.calcExploredCharCount(customReadingPointScrollOffset);

    if (scrollWhenReady) {
      scrollWhenReady = false;

      bookmarkData
        .then((data) => {
          if (!data || !bookmarkManager) {
            return;
          }

          prevIntendedCharCount = data.exploredCharCount || 0;
          bookmarkManager.scrollToBookmark(data, customReadingPointScrollOffset);
        })
        .finally(() => {
          if (autoBookmark) {
            fromEvent(window, 'scroll')
              .pipe(skip(1), debounceTime(autoBookmarkTime * 1000), takeUntil(destroy$))
              .subscribe(() => {
                dispatch('bookmark');
              });
          }

          sectionList$
            .pipe(
              take(1),
              switchMap((sections) => {
                if (!sections.length) {
                  return EMPTY;
                }

                sections.forEach((section) => {
                  const ref = section.reference;
                  const elm = document.getElementById(ref);

                  if (elm) {
                    if (!scrollAdjustment) {
                      scrollAdjustment =
                        Number(
                          getComputedStyle(elm)[
                            verticalMode ? 'marginLeft' : 'marginBottom'
                          ].replace(/px$/, '')
                        ) / 2;
                    }

                    sectionData.set(ref, { ...section, progress: 0 });
                    sectionToElement.set(ref, elm);
                  }
                });

                if (sectionToElement.size) {
                  updateSectionProgress();

                  return fromEvent(window, 'scroll');
                }
                return EMPTY;
              }),
              debounce(() => timer(willNavigate ? 100 : 500)),
              takeUntil(destroy$)
            )
            .subscribe(updateSectionProgress);
        });
    }
    contentReadyEvent = {};
    allowDisplay = true;
  }

  function updateSectionProgress() {
    const entries = [...sectionData.entries()];

    for (let index = 0, { length } = entries; index < length; index += 1) {
      const [ref, entry] = entries[index];

      const elm = sectionToElement.get(ref) as HTMLElement;
      const rect = elm.getBoundingClientRect();

      entry.progress = verticalMode
        ? (Math.min(
            Math.max(
              rect.right +
                (firstDimensionMargin || 0) -
                window.innerWidth +
                customReadingPointScrollOffset,
              0
            ),
            rect.width
          ) /
            (rect.width || 1)) *
          100
        : (Math.abs(
            Math.min(
              Math.max(
                rect.top - (firstDimensionMargin || 0) - customReadingPointScrollOffset,
                -rect.height
              ),
              0
            )
          ) /
            (rect.height || 1)) *
          100;

      sectionData.set(ref, entry);
    }

    willNavigate = false;
    sectionProgress$.next(sectionData);
  }

  function onWheel(ev: WheelEvent) {
    if (verticalMode && !$disableWheelNavigation$ && !$skipKeyDownListener$) {
      scrollFn(ev, fontSize, window.innerWidth);
    }
  }

  function onScroll() {
    requestAnimationFrame(() => {
      if (!calculator) return;

      exploredCharCount = calculator.calcExploredCharCount(customReadingPointScrollOffset);

      if (!isResizeScroll && exploredCharCount) {
        prevIntendedCharCount = exploredCharCount;
      }
      isResizeScroll = false;
    });
  }

  function onHtmlLoad() {
    if (!contentEl) return;

    calculator = new CharacterStatsCalculator(
      contentEl,
      verticalMode ? 'vertical' : 'horizontal',
      verticalMode ? 'rtl' : 'ltr',
      document.documentElement,
      document
    );
    exploredCharCount = 0;
    prevIntendedCharCount = exploredCharCount;
    bookCharCount = calculator.charCount;

    let fontLoaded = false;

    try {
      fontLoaded = document.fonts.check(`${fontSize}px ${fontFamilyGroupOne || 'Noto Serif JP'}`);
    } catch (error: any) {
      logger.error(`Error checking Font Load: ${error.message}`);
      fontLoaded = true;
    }

    if (fontLoaded) {
      dispatch('contentChange', contentEl);
    } else if (!fontLoadingAdded) {
      fontLoadingAdded = true;

      const timeout = isStoredFont(fontFamilyGroupOne, $userFonts$) ? 30000 : 10000;
      const fontLoadTimer = setTimeout(() => {
        if (!contentEl) {
          return;
        }

        logger.error(`Error loading primary Font: ${fontFamilyGroupOne}`);
        dispatch('contentChange', contentEl);
      }, timeout);

      document.fonts.addEventListener('loadingdone', () => {
        clearTimeout(fontLoadTimer);

        if (contentEl) {
          dispatch('contentChange', contentEl);
        }
      });
    }
  }

  nextChapter$.pipe(takeUntil(destroy$)).subscribe((chapterId) => {
    let targetElement = document.getElementById(chapterId);

    if (!targetElement) {
      return;
    }

    const checkForParent = !chapterId.startsWith(prependValue);

    targetElement = checkForParent
      ? targetElement.closest(`div[id^="${prependValue}"]`) || targetElement
      : targetElement;

    willNavigate = true;

    const rect = targetElement.getBoundingClientRect();

    if (verticalMode) {
      window.scrollBy(
        -(
          window.innerWidth -
          rect.right -
          (firstDimensionMargin || 0) -
          customReadingPointScrollOffset -
          (!customReadingPointScrollOffset ||
          (customReadingPointScrollOffset && scrollAdjustment > customReadingPointScrollOffset)
            ? scrollAdjustment
            : 0)
        ),
        0
      );
    } else {
      window.scrollBy(
        0,
        rect.top -
          (firstDimensionMargin || 0) -
          customReadingPointScrollOffset -
          (!customReadingPointScrollOffset ||
          (customReadingPointScrollOffset && scrollAdjustment > customReadingPointScrollOffset)
            ? scrollAdjustment
            : 0)
      );
    }
  });
  let fullLengthDimension = $derived(verticalMode ? 'height' : 'width');
  let modifyingDimension = $derived(verticalMode ? 'width' : 'height');
  let boundSide = $derived(
    verticalMode ? (['left', 'right'] as const) : (['top', 'bottom'] as const)
  );
  run(() => {
    width$.next(width);
  });
  run(() => {
    height$.next(height);
  });
  let maxHeight = $derived(
    verticalMode && secondDimensionMaxValue ? secondDimensionMaxValue : undefined
  );
  run(() => {
    if (secondDimensionMaxValue && contentEl) {
      const dimensionAdjustment = Number(
        getComputedStyle(contentEl)[verticalMode ? 'marginTop' : 'marginRight'].replace(/px$/, '')
      );

      bookmarkAdjustment = `min(max(calc(${`${dimensionAdjustment}px - ${baseAdjustment}`}), ${baseAdjustment}), ${
        dimensionAdjustment ? `${dimensionAdjustment}px` : baseAdjustment
      })`;
    }
  });
  run(() => {
    if (htmlContent) {
      scrollWhenReady = true;
    }
  });
  run(() => {
    if (calculator && width && height && !loadingState) {
      const c = calculator;
      requestAnimationFrame(() => {
        onContentDisplayChange(c);
      });
    }
  });
  run(() => {
    if (autoScrollerConcrete) {
      autoScrollerConcrete.multiplier = multiplier;
      autoScrollerConcrete.verticalMode = verticalMode;
    }
  });
  run(() => {
    if (browser && calculator) {
      bookmarkManagerConcrete =
        browser &&
        calculator &&
        new BookmarkManagerContinuous(calculator, window, firstDimensionMargin || 0);
      bookmarkManager = bookmarkManagerConcrete;
    }
  });
  run(() => {
    if (contentReadyEvent) {
      bookmarkPos = undefined;
      bookmarkData.then((data) => {
        if (!data) return;
        bookmarkPos = bookmarkManagerConcrete?.getBookmarkBarPosition(data);
      });
    }
  });
  run(() => {
    if (browser) {
      pageManagerConcrete = new PageManagerContinuous(verticalMode, firstDimensionMargin, window);
      pageManager = pageManagerConcrete;
    }
  });
  run(() => {
    if ($customReadingPointEnabled$ && contentEl && Number.isFinite(customReadingPoint)) {
      updateCustomReadingPointPosition();
      onScroll();
      updateSectionProgress();
    }
  });
</script>

<div
  bind:this={contentEl}
  style:color={fontColor}
  style:font-size="{fontSize}px"
  style:line-height={lineHeight}
  style:max-width={!verticalMode && secondDimensionMaxValue
    ? `${secondDimensionMaxValue}px`
    : undefined}
  style:max-height={maxHeight ? `${maxHeight}px` : undefined}
  style:padding-left={verticalMode && firstDimensionMargin
    ? `${firstDimensionMargin}px`
    : undefined}
  style:padding-right={verticalMode && firstDimensionMargin
    ? `${firstDimensionMargin}px`
    : undefined}
  style:padding-top={!verticalMode && firstDimensionMargin
    ? `${firstDimensionMargin}px`
    : undefined}
  style:padding-bottom={!verticalMode && firstDimensionMargin
    ? `${firstDimensionMargin}px`
    : undefined}
  style:--font-family-serif={fontFamilyGroupOne}
  style:--font-family-sans-serif={fontFamilyGroupTwo}
  style:--font-weight={fontWeight}
  style:--book-content-hint-furigana-font-color={hintFuriganaFontColor}
  style:--book-content-hint-furigana-shadow-color={hintFuriganaShadowColor}
  style:--book-content-child-height="{maxHeight || height}px"
  style:--book-content-text-margin="{textMarginValue ?? 0}rem"
  style:--book-content-text-intendation="{textIndentation ?? 0}rem"
  style:font-feature-settings={fontFeatureSettings}
  style:text-orientation={verticalTextOrientation}
  class:book-content--writing-vertical-rl={verticalMode}
  class:book-content--writing-horizontal-rl={!verticalMode}
  class:book-content--hide-furigana={hideFurigana}
  class:book-content--hide-spoiler-image={hideSpoilerImage}
  class:book-content--furigana-style-hide={furiganaStyle === FuriganaStyle.Hide}
  class:book-content--furigana-style-partial={furiganaStyle === FuriganaStyle.Partial}
  class:book-content--furigana-style-toggle={furiganaStyle === FuriganaStyle.Toggle}
  class:book-content--furigana-style-full={furiganaStyle === FuriganaStyle.Full}
  class:ttu-apply-font-weight={!!fontWeight}
  class:ttu-apply-important={prioritizeReaderStyles}
  class:ttu-apply-justification={enableTextJustification}
  class:ttu-margin-manual={textMarginMode === 'manual'}
  class:ttu-text-wrap-pretty={enableTextWrapPretty}
  class="book-content m-auto"
>
  <HtmlRenderer html={htmlContent} on:load={onHtmlLoad} />
</div>

{#if firstDimensionMargin}
  <div
    class="fixed z-[5]"
    class:inset-y-0={verticalMode}
    class:inset-x-0={!verticalMode}
    style:background-color={backgroundColor}
    style="{fullLengthDimension}: 100%; {modifyingDimension}: {firstDimensionMargin}px; {boundSide[0]}: 0"
  ></div>
  <div
    class="fixed z-[5]"
    class:inset-y-0={verticalMode}
    class:inset-x-0={!verticalMode}
    style:background-color={backgroundColor}
    style="{fullLengthDimension}: 100%; {modifyingDimension}: {firstDimensionMargin}px; {boundSide[1]}: 0"
  ></div>
{/if}

{#if bookmarkPos}
  {#if verticalMode}
    <div
      class="pointer-events-none absolute text-xl opacity-25"
      style:color={fontColor}
      style:right={`calc(${bookmarkPos.right} + 1rem)`}
      style:top={bookmarkAdjustment}
    >
      <Fa icon={faBookmark} />
    </div>
  {:else}
    <div
      class="pointer-events-none absolute text-sm opacity-25 sm:text-xl"
      style:color={fontColor}
      style:left={bookmarkAdjustment}
      style:top={`calc(${bookmarkPos.top} + 1.5rem)`}
    >
      <Fa icon={faBookmark} />
    </div>
  {/if}
{/if}

{#if !allowDisplay}
  <div
    class="fixed inset-0 flex h-full w-full items-center justify-center text-7xl"
    style:color={fontColor}
    style:background-color={backgroundColor}
  >
    <Fa icon={faSpinner} spin />
  </div>
{/if}

<svelte:body
  use:nonpassive={[
    'wheel',
    () => (event: Event) => {
      if (event instanceof WheelEvent) onWheel(event);
    }
  ]}
  onmousedown={(e) => {
    if ($disableWheelNavigation$ && e.button === 1) {
      e.preventDefault();
    }
  }}
/>
<svelte:window
  onscroll={onScroll}
  onresize={() => {
    if (autoPositionOnResize) {
      isResizeScroll = true;
    }
  }}
/>

<style lang="scss">
  @use '../styles';

  .book-content {
    :global(svg),
    :global(img) {
      max-height: 100vh;
    }
  }

  .book-content--writing-vertical-rl {
    height: 100%;
    > :global(*) {
      margin-left: 6rem;
    }

    :global(img) {
      max-height: var(--book-content-child-height, 100%);
    }
  }

  .book-content--writing-horizontal-rl {
    > :global(*) {
      margin-bottom: 6rem;
    }

    :global(.grouped-image) {
      display: flex;
      flex-direction: row-reverse;
      justify-content: center;

      :global(svg) {
        margin: 0;
      }
    }
  }
</style>
