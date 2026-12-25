// Content lives in /content/*.json at the repo root. The admin dashboard
// (backend/) writes these files; Astro reads them at build time.
import siteJson from '../../../content/site.json';
import projectsJson from '../../../content/projects.json';
import awardsJson from '../../../content/awards.json';
import blogsJson from '../../../content/blogs.json';

export interface Link {
  label: string;
  url: string;
  /** "button" renders a link button, "embed" renders an iframe, "both" renders both. */
  display?: 'button' | 'embed' | 'both';
  style?: 'primary' | 'secondary';
}

export interface Step {
  label: string;
  desc: string;
  img?: string;
  embed?: string;
  linkLabel?: string;
  linkUrl?: string;
}

export interface Project {
  id: string;
  title: string;
  subtitle: string;
  description?: string;
  category?: string;
  year?: string;
  cover?: string;
  featured?: boolean;
  published?: boolean;
  tags?: string[];
  links?: Link[];
  steps?: Step[];
}

export interface Award {
  id: string;
  title: string;
  organization: string;
  year: string;
  placement?: string;
  summary: string;
  description?: string;
  image?: string;
  project?: string;
  featured?: boolean;
  published?: boolean;
  links?: Link[];
}

export interface Blog {
  id: string;
  title: string;
  context: string;
  year?: string;
  body?: string;
  cover?: string;
  published?: boolean;
  country?: string;
  images?: { src: string; caption?: string }[];
}

export interface Stat {
  value: string;
  label: string;
  href?: string;
  /** Count from content instead of using `value`: projects, awards, or countries in the journal. */
  auto?: '' | 'projects' | 'awards' | 'countries';
}

export interface Site {
  name: string;
  brand: string;
  role: string;
  eyebrow?: string;
  headline?: string;
  bio: string;
  footerBlurb?: string;
  location?: string;
  email?: string;
  avatar?: string;
  banner?: string;
  resume?: string;
  skills?: string[];
  stats?: Stat[];
  socials?: { label: string; url: string }[];
  seo: { siteUrl: string; title: string; description: string; keywords?: string; ogImage?: string };
}

const visible = <T extends { published?: boolean }>(items: T[]) => items.filter((i) => i.published !== false);

export const site = siteJson as Site;
export const projects = visible(projectsJson as Project[]);
// Everything keeps the order set in the admin (drag with ↑/↓ there).
export const awards = visible(awardsJson as Award[]);
export const blogs = visible(blogsJson as Blog[]);

/** Countries in the journal: the Country field, or the part after the last comma in the title. */
export const countries = [
  ...new Set(blogs.map((b) => (b.country || (b.title.includes(',') ? b.title.split(',').pop() : '') || '').trim()).filter(Boolean)),
];

/** Banner stats with automatic counts filled in, so numbers never go stale. */
export const stats: Stat[] = (site.stats || []).map((st) => {
  const n = st.auto === 'projects' ? projects.length : st.auto === 'awards' ? awards.length : st.auto === 'countries' ? countries.length : null;
  return n === null ? st : { ...st, value: String(n) };
});

export const featured = <T extends { featured?: boolean }>(items: T[], n: number) => {
  const f = items.filter((i) => i.featured);
  return (f.length ? f : items).slice(0, n);
};

/** Escape text and turn **key terms** into highlighted <strong> (blue, bold, soft band). Safe for set:html. */
export function rich(text = ''): string {
  const esc = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  return esc.replace(/\*\*(.+?)\*\*/g, '<strong class="key">$1</strong>');
}

/** Plain text with the ** markers removed (for meta descriptions). */
export const plain = (text = '') => text.replace(/\*\*(.+?)\*\*/g, '$1');

/** Split plain text into paragraphs on blank lines. */
export const paragraphs = (text = '') =>
  text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);

/** Turn common share URLs (YouTube, Vimeo, Google Drive, Figma) into embeddable URLs. */
export function toEmbedUrl(raw: string): string {
  try {
    const u = new URL(raw);
    const host = u.hostname.replace(/^www\./, '');
    if (host === 'youtube.com' || host === 'm.youtube.com') {
      if (u.pathname.startsWith('/embed/')) return raw;
      const id = u.searchParams.get('v') || u.pathname.split('/shorts/')[1];
      if (id) return `https://www.youtube-nocookie.com/embed/${id}`;
    }
    if (host === 'youtu.be') return `https://www.youtube-nocookie.com/embed${u.pathname}`;
    if (host === 'vimeo.com') return `https://player.vimeo.com/video${u.pathname}`;
    if (host === 'drive.google.com') return raw.replace(/\/view.*$/, '/preview');
    if (host === 'figma.com') return `https://www.figma.com/embed?embed_host=share&url=${encodeURIComponent(raw)}`;
    return raw;
  } catch {
    return raw;
  }
}

export const isExternal = (url = '') => /^https?:\/\//.test(url);

/** Video files (e.g. uploaded to R2 through the admin). */
export const isVideo = (url = '') => /\.(mp4|webm|mov)(\?.*)?$/i.test(url);
/** Uploaded videos have a poster frame next to them with the same name. */
export const posterFor = (url = '') => url.replace(/\.(mp4|webm|mov)(\?.*)?$/i, '.jpg');
/** A still image to use where only images work (social previews). */
export const stillFor = (url?: string) => (url && isVideo(url) ? posterFor(url) : url);
