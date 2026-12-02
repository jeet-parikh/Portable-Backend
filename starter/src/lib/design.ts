// Layout choices that are not numbers (those are in styles/tokens.css).
// Part of the design, not the content: the importer measures them from the
// artist's previous site and design edits may change them.
import raw from '../design.json';

export interface Design {
  nav: {
    placement: 'top' | 'side';              // menu across the top, or a column on the left
    align: 'split' | 'left' | 'center';     // top menu: name left + links right, all left, or centred
    style: 'plain' | 'chips';               // text links, or small filled buttons
    listWorks?: boolean;                    // the menu names each work (small sites with a side menu)
  };
  logo: { src: string; width: number; height: number; alt?: string } | null;
  grid: {
    kind: 'even' | 'masonry';               // equal cells, or pictures at their own proportions
    caption: 'below' | 'over' | 'hover' | 'none';
  };
  work: {
    text: 'above' | 'below' | 'left' | 'right';
    align: 'center' | 'left';
  };
  home?: 'grid' | 'gallery';                // gallery: a one-page portfolio, the first work's pictures are the home page
  intro: 'plain' | 'statement';             // statement: large type, the first thing on the home page
}

export const design = raw as Design;
