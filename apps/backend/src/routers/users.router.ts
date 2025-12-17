import { zValidator } from '@hono/zod-validator';
import {
  $users,
  $user_profiles,
  $user_data_sources,
  eq,
  type UserWorkProfile,
  type UserInterestsProfile,
  type UserGeographyProfile,
  type UserPreferencesProfile,
  type UserCurrentFocusProfile,
} from '@meridian/database';
import { Hono } from 'hono';
import { z } from 'zod';
import type { HonoEnv } from '../app';
import { Logger } from '../lib/logger';
import { tryCatchAsync } from '../lib/tryCatchAsync';
import { getDb, hasValidAuthToken } from '../lib/utils';

const logger = new Logger({ router: 'users' });

// Validation schemas
const createUserSchema = z.object({
  email: z.string().email(),
  name: z.string().optional(),
});

const updateProfileSchema = z.object({
  work: z
    .object({
      industry: z.string().optional(),
      companyType: z.string().optional(),
      company: z.string().optional(),
      role: z.string().optional(),
      seniority: z.string().optional(),
      department: z.string().optional(),
      specialization: z.string().optional(),
    })
    .optional(),
  interests: z
    .object({
      hobbies: z.array(z.string()).optional(),
      passions: z.array(z.string()).optional(),
      topics: z.array(z.string()).optional(),
      companies: z.array(z.string()).optional(),
      people: z.array(z.string()).optional(),
      technologies: z.array(z.string()).optional(),
    })
    .optional(),
  geography: z
    .object({
      location: z.string().optional(),
      country: z.string().optional(),
      regionsOfInterest: z.array(z.string()).optional(),
      localNewsRadius: z.number().optional(),
    })
    .optional(),
  preferences: z
    .object({
      briefStyle: z.enum(['analytical', 'executive', 'conversational', 'technical']).optional(),
      depth: z.enum(['summary', 'detailed', 'deep-dive']).optional(),
      focusAreas: z.array(z.string()).optional(),
      avoidTopics: z.array(z.string()).optional(),
      blockedTopics: z.array(z.string()).optional(),
      blockedSources: z.array(z.string()).optional(),
      diversityLevel: z.number().min(0).max(1).optional(),
    })
    .optional(),
  currentFocus: z
    .object({
      query: z.string().optional(),
      researchTopics: z.array(z.string()).optional(),
      activeProjects: z.array(z.string()).optional(),
      timeframe: z.enum(['thisWeek', 'thisMonth', 'thisQuarter', 'ongoing']).optional(),
    })
    .optional(),
});

const addSourceSchema = z.object({
  name: z.string(),
  url: z.string().url(),
});

const route = new Hono<HonoEnv>()
  // GET /users/:id - Get user by ID
  .get(
    '/:id',
    zValidator('param', z.object({ id: z.coerce.number() })),
    async c => {
      const { id } = c.req.valid('param');
      const routeLogger = logger.child({ operation: 'get-user', user_id: id });

      const db = getDb(c.env.HYPERDRIVE);
      const result = await tryCatchAsync(
        db.query.$users.findFirst({
          where: eq($users.id, id),
        })
      );

      if (result.isErr()) {
        const error = result.error instanceof Error ? result.error : new Error(String(result.error));
        routeLogger.error('Failed to fetch user', undefined, error);
        return c.json({ error: 'Failed to fetch user' }, 500);
      }

      if (!result.value) {
        return c.json({ error: 'User not found' }, 404);
      }

      return c.json(result.value);
    }
  )

  // POST /users - Create new user
  .post('/', zValidator('json', createUserSchema), async c => {
    const data = c.req.valid('json');
    const routeLogger = logger.child({ operation: 'create-user', email: data.email });

    const db = getDb(c.env.HYPERDRIVE);

    // Check if user already exists
    const existingResult = await tryCatchAsync(
      db.query.$users.findFirst({
        where: eq($users.email, data.email),
      })
    );

    if (existingResult.isOk() && existingResult.value) {
      routeLogger.info('User already exists, returning existing user');
      return c.json(existingResult.value);
    }

    const result = await tryCatchAsync(
      db
        .insert($users)
        .values({
          email: data.email,
          name: data.name,
        })
        .returning()
    );

    if (result.isErr()) {
      const error = result.error instanceof Error ? result.error : new Error(String(result.error));
      routeLogger.error('Failed to create user', undefined, error);
      return c.json({ error: 'Failed to create user' }, 500);
    }

    const user = result.value[0];

    // Create empty profile for new user
    await tryCatchAsync(
      db.insert($user_profiles).values({
        user_id: user.id,
      })
    );

    routeLogger.info('User created successfully', { user_id: user.id });
    return c.json(user, 201);
  })

  // GET /users/:id/profile - Get user profile
  .get(
    '/:id/profile',
    zValidator('param', z.object({ id: z.coerce.number() })),
    async c => {
      const { id } = c.req.valid('param');
      const routeLogger = logger.child({ operation: 'get-profile', user_id: id });

      const db = getDb(c.env.HYPERDRIVE);
      const result = await tryCatchAsync(
        db.query.$user_profiles.findFirst({
          where: eq($user_profiles.user_id, id),
        })
      );

      if (result.isErr()) {
        const error = result.error instanceof Error ? result.error : new Error(String(result.error));
        routeLogger.error('Failed to fetch profile', undefined, error);
        return c.json({ error: 'Failed to fetch profile' }, 500);
      }

      if (!result.value) {
        // Return empty profile structure if none exists
        return c.json({
          user_id: id,
          work: null,
          interests: null,
          geography: null,
          preferences: null,
          current_focus: null,
        });
      }

      return c.json(result.value);
    }
  )

  // PUT /users/:id/profile - Update user profile
  .put(
    '/:id/profile',
    zValidator('param', z.object({ id: z.coerce.number() })),
    zValidator('json', updateProfileSchema),
    async c => {
      const { id } = c.req.valid('param');
      const data = c.req.valid('json');
      const routeLogger = logger.child({ operation: 'update-profile', user_id: id });

      const db = getDb(c.env.HYPERDRIVE);

      // Check if profile exists
      const existingResult = await tryCatchAsync(
        db.query.$user_profiles.findFirst({
          where: eq($user_profiles.user_id, id),
        })
      );

      if (existingResult.isErr()) {
        const error = existingResult.error instanceof Error ? existingResult.error : new Error(String(existingResult.error));
        routeLogger.error('Failed to check existing profile', undefined, error);
        return c.json({ error: 'Failed to update profile' }, 500);
      }

      const updateData = {
        work: data.work as UserWorkProfile | undefined,
        interests: data.interests as UserInterestsProfile | undefined,
        geography: data.geography as UserGeographyProfile | undefined,
        preferences: data.preferences as UserPreferencesProfile | undefined,
        current_focus: data.currentFocus as UserCurrentFocusProfile | undefined,
        updated_at: new Date(),
      };

      let result;
      if (!existingResult.value) {
        // Create new profile if doesn't exist
        result = await tryCatchAsync(
          db
            .insert($user_profiles)
            .values({
              user_id: id,
              ...updateData,
            })
            .returning()
        );
      } else {
        // Update existing profile
        result = await tryCatchAsync(
          db
            .update($user_profiles)
            .set(updateData)
            .where(eq($user_profiles.user_id, id))
            .returning()
        );
      }

      if (result.isErr()) {
        const error = result.error instanceof Error ? result.error : new Error(String(result.error));
        routeLogger.error('Failed to update profile', undefined, error);
        return c.json({ error: 'Failed to update profile' }, 500);
      }

      routeLogger.info('Profile updated successfully');
      return c.json(result.value[0]);
    }
  )

  // GET /users/:id/sources - Get user's custom RSS sources
  .get(
    '/:id/sources',
    zValidator('param', z.object({ id: z.coerce.number() })),
    async c => {
      const { id } = c.req.valid('param');
      const routeLogger = logger.child({ operation: 'get-sources', user_id: id });

      const db = getDb(c.env.HYPERDRIVE);
      const result = await tryCatchAsync(
        db.query.$user_data_sources.findMany({
          where: eq($user_data_sources.user_id, id),
        })
      );

      if (result.isErr()) {
        const error = result.error instanceof Error ? result.error : new Error(String(result.error));
        routeLogger.error('Failed to fetch sources', undefined, error);
        return c.json({ error: 'Failed to fetch sources' }, 500);
      }

      return c.json(result.value);
    }
  )

  // POST /users/:id/sources - Add custom RSS feed
  .post(
    '/:id/sources',
    zValidator('param', z.object({ id: z.coerce.number() })),
    zValidator('json', addSourceSchema),
    async c => {
      const { id } = c.req.valid('param');
      const data = c.req.valid('json');
      const routeLogger = logger.child({ operation: 'add-source', user_id: id, source_url: data.url });

      const db = getDb(c.env.HYPERDRIVE);

      const result = await tryCatchAsync(
        db
          .insert($user_data_sources)
          .values({
            user_id: id,
            name: data.name,
            source_type: 'RSS',
            config: {
              source_type: 'RSS' as const,
              config: {
                url: data.url,
                rss_paywall: false,
                config_schema_version: '1.0' as const,
              },
            },
          })
          .returning()
      );

      if (result.isErr()) {
        const error = result.error instanceof Error ? result.error : new Error(String(result.error));
        routeLogger.error('Failed to add source', undefined, error);
        return c.json({ error: 'Failed to add source' }, 500);
      }

      routeLogger.info('Source added successfully', { source_id: result.value[0].id });
      return c.json(result.value[0], 201);
    }
  )

  // DELETE /users/:id/sources/:sourceId - Remove RSS feed
  .delete(
    '/:id/sources/:sourceId',
    zValidator(
      'param',
      z.object({
        id: z.coerce.number(),
        sourceId: z.coerce.number(),
      })
    ),
    async c => {
      const { id, sourceId } = c.req.valid('param');
      const routeLogger = logger.child({ operation: 'delete-source', user_id: id, source_id: sourceId });

      const db = getDb(c.env.HYPERDRIVE);

      // Verify source belongs to user
      const existingResult = await tryCatchAsync(
        db.query.$user_data_sources.findFirst({
          where: eq($user_data_sources.id, sourceId),
        })
      );

      if (existingResult.isErr()) {
        const error = existingResult.error instanceof Error ? existingResult.error : new Error(String(existingResult.error));
        routeLogger.error('Failed to verify source ownership', undefined, error);
        return c.json({ error: 'Failed to delete source' }, 500);
      }

      if (!existingResult.value || existingResult.value.user_id !== id) {
        return c.json({ error: 'Source not found' }, 404);
      }

      const result = await tryCatchAsync(db.delete($user_data_sources).where(eq($user_data_sources.id, sourceId)));

      if (result.isErr()) {
        const error = result.error instanceof Error ? result.error : new Error(String(result.error));
        routeLogger.error('Failed to delete source', undefined, error);
        return c.json({ error: 'Failed to delete source' }, 500);
      }

      routeLogger.info('Source deleted successfully');
      return c.json({ success: true });
    }
  );

export default route;
