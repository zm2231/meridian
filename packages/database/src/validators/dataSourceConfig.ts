import { z } from 'zod';

// RSS Source Configuration Schema v1.0
export const RssSourceConfigV1 = z.object({
  url: z.string().url(),
  rss_paywall: z.boolean().optional().default(false),
  config_schema_version: z.literal('1.0'),
});

// Exa Source Configuration Schema v1.0
// For AI-powered web search via Exa API
export const ExaSourceConfigV1 = z.object({
  query: z.string().min(1), // Search query
  num_results: z.number().int().min(1).max(100).default(20),
  days_back: z.number().int().min(1).max(30).default(7),
  use_autoprompt: z.boolean().default(true), // Let Exa optimize query
  include_domains: z.array(z.string()).optional(),
  exclude_domains: z.array(z.string()).optional(),
  config_schema_version: z.literal('1.0'),
});

// Base Data Source Configuration Wrapper
// Discriminated union that can wrap different source configs
export const DataSourceConfigWrapper = z.discriminatedUnion('source_type', [
  z.object({
    source_type: z.literal('RSS'),
    config: RssSourceConfigV1,
  }),
  z.object({
    source_type: z.literal('EXA'),
    config: ExaSourceConfigV1,
  }),
]);

// Type exports for TypeScript usage
export type RssSourceConfigV1Type = z.infer<typeof RssSourceConfigV1>;
export type ExaSourceConfigV1Type = z.infer<typeof ExaSourceConfigV1>;
export type DataSourceConfigWrapperType = z.infer<typeof DataSourceConfigWrapper>;
