import { z } from 'zod';

// Limits are also enforced by the root helper, independently of the HTTP process.
export const settingsDefaults = {
  motd: 'A Phirmy world',
  difficulty: 'normal',
  gamemode: 'survival',
  'force-gamemode': false,
  'white-list': false,
  'max-players': 6,
  'view-distance': 6,
  'simulation-distance': 4,
  'spawn-protection': 0,
  'allow-flight': false,
  pvp: true,
};
export const settingsSchema = z
  .object({
    motd: z
      .string()
      .min(1)
      .max(80)
      .regex(/^[^\u0000-\u001f\u007f]*$/)
      .optional(),
    difficulty: z.enum(['peaceful', 'easy', 'normal', 'hard']).optional(),
    gamemode: z.enum(['survival', 'creative', 'adventure', 'spectator']).optional(),
    'force-gamemode': z.boolean().optional(),
    'white-list': z.boolean().optional(),
    'max-players': z.number().int().min(1).max(6).optional(),
    'view-distance': z.number().int().min(2).max(6).optional(),
    'simulation-distance': z.number().int().min(2).max(4).optional(),
    'spawn-protection': z.number().int().min(0).max(32).optional(),
    'allow-flight': z.boolean().optional(),
    pvp: z.boolean().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, { message: 'Choose at least one setting' });
export const software = {
  name: 'Paper',
  version: '26.3',
  build: 238,
  java: 25,
  edition: 'Java + Bedrock crossplay',
  geyser: '2.12.1',
  floodgate: '2.2.5',
};
