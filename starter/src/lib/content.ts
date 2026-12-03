// The content contract. Everything a visitor reads or sees comes from
// content/site.json, which Portable's backend regenerates on every publish.
// Templates may present these fields any way they like but must not hardcode
// content, rename fields, or read content from anywhere else.
import raw from '../../content/site.json';

export interface Media {
  type: 'image' | 'video' | 'embed';
  src: string;            // path under /media, or an embed URL
  srcset?: string;        // responsive variants for images
  width?: number;
  height?: number;
  alt?: string;
  caption?: string;
  span?: number;          // share of the row's width this item takes on its work page (0–1)
  row?: boolean;          // starts a new row on its work page
  poster?: string;        // for video
}

export interface Work {
  id: string;             // also the URL slug
  title: string;
  year?: string;
  section?: string;       // Section.id
  tags?: string[];
  visible: boolean;       // the "eye" toggle in the sketchbook
  text?: string[];        // paragraphs
  details?: { label: string; value: string }[];
  cover?: Media | null;   // main image for the index
  covers?: Media[];       // all images the index shows for this work (cover first)
  sourceUrl?: string;     // where the work lived on the artist's previous site
  media: Media[];
}

export interface Block {
  type: 'heading' | 'text' | 'list' | 'links' | 'image';
  text?: string;
  title?: string;
  items?: { text: string; href?: string; note?: string }[];
  media?: Media;
}

export interface Page { id: string; title: string; blocks: Block[] }
export interface Section { id: string; title: string }

export interface SiteContent {
  site: {
    title: string;
    description?: string;
    lang?: string;
    intro?: string;
    email?: string;
    links?: { label: string; href: string }[];
    footer?: string;
    favicon?: string;
    cover?: Media;                             // full-screen picture for a cover home page
    enter?: { label: string; href: string };   // the cover's way in
  menu?: { label: string; href: string | null; section?: string; level?: number; gap?: boolean; tucked?: boolean }[]; // the menu as the original site has it
  };
  sections: Section[];
  works: Work[];
  pages: Page[];
}

export const content = raw as unknown as SiteContent;
export const site = content.site;
export const sections = content.sections;
export const pages = content.pages;
/** Works shown on the site, in the order the artist arranged them. */
export const works = content.works.filter((w) => w.visible !== false);
export const worksIn = (sectionId: string) => works.filter((w) => w.section === sectionId);
export const sectionTitle = (id?: string) => sections.find((s) => s.id === id)?.title ?? '';
