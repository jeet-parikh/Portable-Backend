// Layout choices that are not numbers (those are in styles/tokens.css).
// Part of the design, not the content: the importer measures them from the
// artist's previous site and design edits may change them.
import raw from '../design.json';

export interface Design {
  nav: {
    placement: 'top' | 'side';              // menu across the top, or a column at one side
    side?: 'left' | 'right';                // which side the column is on (left when absent)
    align: 'split' | 'left' | 'center';     // top menu: name left + links right, all left, or centred
    style: 'plain' | 'chips';               // text links, or small filled buttons
    listWorks?: boolean;                    // the menu names each work (small sites with a side menu)
    hideLead?: boolean;                     // the gallery home page has no menu entry of its own
  };
  logo: { src: string; width: number; height: number; alt?: string } | null;
  grid: {
    kind: 'even' | 'masonry';               // equal cells, or pictures at their own proportions
    caption: 'below' | 'over' | 'hover' | 'none';
    sizes?: string;                         // how wide a cell is on screen, so browsers fetch a fitting picture
  };
  work: {
    text: 'above' | 'below' | 'left' | 'right' | 'side'; // side: at the foot of the menu column
    align: 'center' | 'left';
    media?: 'stack' | 'slideshow' | 'strip'; // pictures down the page, one at a time, or a row that scrolls sideways
    title?: boolean;                        // false: the page shows no heading (the menu already names the work)
    index?: boolean;                        // the index of works repeats under every work
  };
  home?: 'grid' | 'gallery' | 'cover' | 'hero';      // gallery: the first work's pictures are the home page; cover: one full-screen picture and a way in
  intro: 'plain' | 'statement';             // statement: large type, the first thing on the home page
}

export const design = raw as Design;
