import React, { CSSProperties } from 'react';
import { BookOpen, Users } from 'lucide-react';
import { CurrentBook } from './homeData';
import { ModuleSize } from './layout';
import { ChapterBar, Cover, FOCUS, HomeData, HomeTarget, leftText, MUTE, percentText, SOFT, SOLID, Title } from './modules';

/** Characters in the widest line of a title when it is wrapped onto at most this many lines. */
export function titleWidth(title: string, lines: number): number {
  const words = title.trim().split(/\s+/);
  let width = Math.max(1, ...words.map((w) => w.length));
  for (; ; width++) {
    let used = 1;
    let at = 0;
    for (const w of words) {
      if (at && at + 1 + w.length > width) {
        used++;
        at = w.length;
      } else at += (at ? 1 : 0) + w.length;
    }
    if (used <= lines) return width;
  }
}

/** A letter of the title font in ems, generous enough that a word of wide letters still fits. */
const LETTER = 0.62;

/**
 * The largest type a title can have in a column `wide` (cqw) by `tall` (px). For each number of lines it
 * takes the smaller of what the width and the height allow, and the browser picks the best of those.
 */
export function fitTitle(title: string, wide: number, tall: number, biggest: number, lines: number): string {
  const sizes = Array.from({ length: lines }, (_, i) => {
    const high = Math.min(biggest, tall / ((i + 1) * 1.08));
    return `min(${high.toFixed(1)}px, ${(wide / (titleWidth(title, i + 1) * LETTER)).toFixed(2)}cqw)`;
  });
  return `max(15px, ${sizes.join(', ')})`;
}

/** Type that shrinks only when the longest word would not fit in a column `wide` (cqw), so words are never cut. */
export function longWordSize(title: string, wide: number): string {
  return `min(1em, ${(wide / (titleWidth(title, Infinity) * LETTER)).toFixed(2)}cqw)`;
}

/** Room for the title on a phone and on a wide screen, then the smallest height of the whole banner's inside. */
const ROOM: Record<ModuleSize, { phone: [wide: number, tall: number]; wide: [tall: number, biggest: number]; height: string }> = {
  s: { phone: [55, 62], wide: [60, 58], height: 'min-h-[138px] [@container(min-width:34rem)]:min-h-[142px]' },
  m: { phone: [49, 88], wide: [100, 68], height: 'min-h-[204px] [@container(min-width:34rem)]:min-h-[202px]' },
  l: { phone: [49, 128], wide: [84, 76], height: 'min-h-[268px] [@container(min-width:34rem)]:min-h-[252px]' },
};

// Placed from the right edge, so the text column on the left keeps clear of them.
const CIRCLE: Record<ModuleSize, string> = {
  s: '-right-[90px] -top-[40px] w-[216px]',
  m: '-right-[136px] -top-[36px] w-[274px]',
  l: '-right-[84px] -top-[70px] w-[232px]',
};
const COVER: Record<ModuleSize, string> = {
  s: '-right-[2px] top-[3px] w-[112px]',
  m: '-right-[24px] top-[14px] w-[134px]',
  l: 'right-[8px] -top-[2px] w-[104px]',
};
const WIDE_CIRCLE =
  '[@container(min-width:34rem)]:-right-[10cqw] [@container(min-width:34rem)]:top-1/2 [@container(min-width:34rem)]:w-[54cqw] [@container(min-width:34rem)]:-translate-y-1/2';
const WIDE_COVER =
  '[@container(min-width:34rem)]:right-[10cqw] [@container(min-width:34rem)]:-top-[4px] [@container(min-width:34rem)]:w-[min(216px,25cqw)]';

interface Props {
  size: ModuleSize;
  now: CurrentBook;
  data: HomeData;
}

/** Continue reading in the Bold style: the cover, tilted, on a circle in another of its colors. */
export const BoldBanner: React.FC<Props> = ({ size, now, data }) => {
  const { book } = now;
  const room = ROOM[size];
  const left = leftText(now.secondsLeft);
  const chapter = now.chapter && now.chapter.length < 60 ? now.chapter : null;
  const go = (target: HomeTarget) => () => data.onGo(target);
  const open = () => data.onOpen(book);
  // Only a title sure to stay on one line leaves room for more in the slim banner on a phone.
  const roomy = titleWidth(book.title, 1) <= 12;
  const hasPeople = data.people.length > 0;
  const WIDE_ONLY = 'hidden [@container(min-width:34rem)]:inline';

  const title = (
    <h3
      className="-mb-[0.14em] line-clamp-4 break-words pb-[0.14em] font-serif font-bold leading-[1.08] tracking-[-0.02em] [font-size:var(--narrow)] [@container(min-width:34rem)]:[font-size:var(--broad)]"
      style={
        {
          '--narrow': fitTitle(book.title, room.phone[0], room.phone[1], 39, size === 's' ? 3 : 4),
          '--broad': fitTitle(book.title, 48, room.wide[0], room.wide[1], 3),
        } as CSSProperties
      }
    >
      {book.title}
    </h3>
  );
  const author = <p className={`mt-1 truncate text-[15px] ${MUTE}`}>{book.authors.join(', ')}</p>;
  const peopleIcon = hasPeople && (
    <button onClick={go({ page: 'people' })} aria-label="Who's who" title="Who's who" className={`${SOFT} w-11 shrink-0 !px-0`}>
      <Users className="h-[19px] w-[19px]" />
    </button>
  );
  const column = 'flex flex-1 flex-col [@container(min-width:34rem)]:w-[50cqw] [@container(min-width:34rem)]:justify-center';

  return (
    <div className={`relative flex flex-1 flex-col ${room.height}`}>
      <span aria-hidden="true" className={`absolute aspect-square rounded-full bg-[var(--m-pop)] ${CIRCLE[size]} ${WIDE_CIRCLE}`} />
      <div aria-hidden="true" className={`absolute rotate-[7deg] ${COVER[size]} ${WIDE_COVER}`}>
        <Cover book={book} data={data} className="!rounded-lg !shadow-[0_18px_32px_-10px_rgb(0_0_0/0.6)]" />
      </div>

      {size === 's' && (
        <div className={`relative w-[55cqw] ${column}`}>
          {title}
          <p className={`mt-1 truncate text-[15px] leading-5 ${MUTE}`}>
            {book.authors.join(', ')}
            <span className={WIDE_ONLY}>{[chapter, left].filter(Boolean).map((t) => ` · ${t}`)}</span>
          </p>
          {roomy && left && <p className={`truncate text-[15px] leading-5 [@container(min-width:34rem)]:hidden ${MUTE}`}>{left}</p>}
          <div className="mt-auto flex gap-2.5 pt-2 [@container(min-width:34rem)]:mt-1.5">
            <button
              onClick={open}
              aria-label={`Continue ${book.title}, ${percentText(now.percent)} read`}
              className={`relative inline-flex h-11 w-[min(10rem,53cqw)] items-center justify-between overflow-hidden rounded-xl bg-[color-mix(in_srgb,var(--m-ink)_84%,var(--m-bg))] px-3 text-sm font-semibold text-[var(--m-bg)] transition hover:opacity-90 [@container(min-width:34rem)]:w-64 [@container(min-width:34rem)]:px-4 ${FOCUS}`}
            >
              <span className="absolute inset-y-0 left-0 bg-[var(--m-ink)]" style={{ width: percentText(now.percent) }} />
              <span className="relative inline-flex items-center gap-2"><BookOpen className="h-[18px] w-[18px]" /> Continue</span>
              <span className="relative font-bold">{percentText(now.percent)}</span>
            </button>
            {hasPeople && <span className="hidden [@container(min-width:34rem)]:block">{peopleIcon}</span>}
          </div>
        </div>
      )}

      {size === 'm' && (
        <div className={`relative w-[49cqw] ${column}`}>
          {title}
          {author}
          <div className="mt-auto flex flex-col gap-2.5 pt-2 [@container(min-width:34rem)]:mt-2.5 [@container(min-width:34rem)]:flex-row-reverse [@container(min-width:34rem)]:items-center [@container(min-width:34rem)]:gap-5">
            <div className="w-[45cqw] [@container(min-width:34rem)]:w-auto [@container(min-width:34rem)]:min-w-0 [@container(min-width:34rem)]:flex-1">
              <ChapterBar percent={now.percent} chapters={data.chapters} tight />
              <p className={`mt-1.5 truncate text-sm ${MUTE}`}>
                {chapter && <span className={WIDE_ONLY}>{chapter} · </span>}
                {percentText(now.percent)}
                {left && ` · ${left.replace('About ', '')}`}
              </p>
            </div>
            <div className="flex gap-2">
              <button onClick={open} className={`${SOLID} shrink-0 !px-3.5 [@container(min-width:34rem)]:!px-5`}><BookOpen className="h-[18px] w-[18px]" /> Continue</button>
              {peopleIcon}
            </div>
          </div>
        </div>
      )}

      {size === 'l' && (
        <div className={`relative ${column}`}>
          <div className={`hidden text-sm [@container(min-width:34rem)]:flex ${MUTE}`}><Title onOpen={go({ page: 'continue' })}>You left off here</Title></div>
          <div className="flex min-h-[160px] w-[49cqw] flex-col justify-center [@container(min-width:34rem)]:min-h-0 [@container(min-width:34rem)]:w-auto">
            {title}
            {author}
          </div>
          <div className="mt-auto pt-3 [@container(min-width:34rem)]:mt-0">
            <ChapterBar percent={now.percent} chapters={data.chapters} />
            <p className={`mt-1.5 flex justify-between gap-4 text-sm ${MUTE}`}>
              <span className="min-w-0 truncate">{[chapter, percentText(now.percent)].filter(Boolean).join(' · ')}</span>
              <span className="shrink-0">{left}</span>
            </p>
            <div className="mt-3 flex gap-2.5">
              <button onClick={open} className={`${SOLID} flex-1 [@container(min-width:34rem)]:flex-none`}><BookOpen className="h-[18px] w-[18px]" /> Continue</button>
              {hasPeople && <button className={SOFT} onClick={go({ page: 'people' })}>Who's who</button>}
            </div>
          </div>
        </div>
      )}
      {/* Clicking the banner itself leads to everything being read; the large size has a visible title for that. */}
      {size !== 'l' && <button data-open className="sr-only" onClick={go({ page: 'continue' })}>Everything you're reading</button>}
    </div>
  );
};
