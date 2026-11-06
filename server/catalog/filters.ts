export const contentSorts = ['relevance', 'downloads', 'newest', 'updated'] as const;
export const contentCategories = [
  'utility',
  'optimization',
  'management',
  'economy',
  'minigame',
  'game-mechanics',
  'adventure',
  'decoration',
  'technology',
  'worldgen',
  'library',
] as const;
export type ContentSort = (typeof contentSorts)[number];
export type ContentCategory = (typeof contentCategories)[number];
