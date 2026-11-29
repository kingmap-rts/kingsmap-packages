/**
 * News and "what's new" (KAN-118): kept in the backend's database, written from the admin page,
 * read by the game's start page.
 *
 *   GET    /api/news?page&limit&lang                     → NewsListResponse (published only)
 *   GET    /api/news/latest?since&until&lang             → NewsLatestResponse
 *   GET    /api/admin/news                               → AdminNewsListResponse (drafts too)
 *   POST   /api/admin/news            ← AdminNewsInput   → AdminNewsItem · 400
 *   PATCH  /api/admin/news/:id        ← AdminNewsPatch   → AdminNewsItem · 400 · 404
 *   DELETE /api/admin/news/:id                           → 204 · 404
 *   POST   /api/admin/news/:id/publish                   → AdminNewsItem · 400 no title · 404
 *   POST   /api/admin/news/:id/unpublish                 → AdminNewsItem · 404
 *
 * Texts are simple Markdown (headings, lists, bold, italic, code, links, images); the game renders
 * it without raw HTML.
 */

/** what an entry is */
export enum NewsKind {
  /** a piece of news */
  News = 'news',
  /** patch notes of a game version (`version` is set) */
  Patch = 'patch',
  /** an event announcement */
  Event = 'event',
}

/** the languages an entry is written in */
export type NewsLang = 'uk' | 'en';

export enum NewsLimits {
  TitleMax = 120,
  BodyMax = 8000,
  ImageUrlMax = 500,
  PageDefault = 20,
  PageMax = 50,
}

/** one published entry, in one language (the asked one, else the other) */
export interface NewsItem {
  id: number;
  kind: NewsKind;
  /** the game version of patch notes, X.Y.Z; null for other kinds */
  version: string | null;
  title: string;
  /** Markdown */
  body: string;
  /** https only */
  imageUrl: string | null;
  /** ISO time */
  publishedAt: string;
  pinned: boolean;
  /** the language of title and body (another than asked when the entry lacks it) */
  lang: NewsLang;
}

/** GET /api/news: pinned first, then newest first */
export interface NewsListResponse {
  items: NewsItem[];
  page: number;
  /** another page follows */
  more: boolean;
}

/** GET /api/news/latest: the newest published patch notes with since < version ≤ until */
export interface NewsLatestResponse {
  item: NewsItem | null;
}

/** an entry as the admin page edits it: both languages ('' = not written) */
export interface AdminNewsItem {
  id: number;
  kind: NewsKind;
  version: string | null;
  titleUk: string;
  titleEn: string;
  bodyUk: string;
  bodyEn: string;
  imageUrl: string | null;
  /** ISO; null = a draft */
  publishedAt: string | null;
  pinned: boolean;
  /** the superuser who created it; null for entries moved in by a migration */
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

/** GET /api/admin/news: every entry, drafts first, then like the public list */
export interface AdminNewsListResponse {
  items: AdminNewsItem[];
}

/** POST /api/admin/news: a new draft */
export interface AdminNewsInput {
  kind: NewsKind;
  /** required for patch notes */
  version?: string | null;
  titleUk?: string;
  titleEn?: string;
  bodyUk?: string;
  bodyEn?: string;
  imageUrl?: string | null;
  pinned?: boolean;
}

/** PATCH /api/admin/news/:id: only the fields given change */
export type AdminNewsPatch = Partial<AdminNewsInput>;

/** a 400 of the admin news endpoints */
export enum NewsError {
  BadKind = 'bad_kind',
  BadVersion = 'bad_version',
  NoTitle = 'no_title',
  TooLong = 'too_long',
  BadImage = 'bad_image',
}
