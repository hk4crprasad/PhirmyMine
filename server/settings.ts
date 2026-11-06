import { z } from 'zod';
import { advancedProperties } from './property-fields.ts';

const advancedSchema = Object.fromEntries(
  Object.entries(advancedProperties).map(([key, field]) => {
    switch (field.kind) {
      case 'boolean':
        return [key, z.boolean().optional()];
      case 'integer':
        return [key, z.number().int().min(field.min).max(field.max).optional()];
      case 'choice':
        return [key, z.enum(field.options).optional()];
      case 'text':
        return [
          key,
          z
            .string()
            .max(field.limit)
            .regex(/^[^\u0000-\u001f\u007f\u0085\u2028\u2029]*$/)
            .refine(
              (value) => {
                if (!value || !field.format) return true;
                if (field.format === 'sha1') return /^[a-f0-9]{40}$/i.test(value);
                if (field.format === 'uuid')
                  return /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
                try {
                  if (field.format === 'json') {
                    const component = JSON.parse(value);
                    return component !== null && ['string', 'object'].includes(typeof component);
                  }
                  if (!/^https:\/\/[a-z0-9[]/i.test(value) || /[\s\\]/.test(value)) return false;
                  const url = new URL(value);
                  return url.protocol === 'https:' && !url.username && !url.password;
                } catch {
                  return false;
                }
              },
              { message: 'Invalid ' + (field.format ?? 'text') + ' value' },
            )
            .optional(),
        ];
    }
  }),
);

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
  'online-mode': true,
};
export const settingsSchema = z
  .object({
    ...advancedSchema,
    motd: z
      .string()
      .min(1)
      .max(80)
      .regex(/^[^\u0000-\u001f\u007f\u0085\u2028\u2029]*$/)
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
    'online-mode': z.boolean().optional(),
    confirmIdentityChange: z.literal(true).optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).some((key) => key !== 'confirmIdentityChange'), {
    message: 'Choose at least one setting',
  });
export const software = {
  name: 'Paper',
  version: '26.3',
  build: 238,
  java: 25,
  edition: 'Java + Bedrock crossplay',
  geyser: '2.12.1',
  floodgate: '2.2.5',
};
