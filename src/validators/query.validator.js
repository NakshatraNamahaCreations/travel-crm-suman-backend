import { z } from 'zod';

const objectId = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id');

const phone = z.object({
  countryCode: z.string().default('91'),
  number: z.string().min(4),
  isPrimary: z.boolean().optional(),
});

// A blank date box clears the date instead of failing as an invalid date.
const optDate = z.preprocess((v) => (v === '' ? null : v), z.coerce.date().nullable().optional());

const travelLeg = z.object({
  mode: z.string().trim().optional(),
  reference: z.string().trim().optional(),
  date: optDate,
  time: z.string().trim().optional(),
  notes: z.string().trim().optional(),
});

export const createQuerySchema = z.object({
  source: objectId.optional(),
  referenceId: z.string().optional(),
  salesTeam: objectId.optional(),
  tags: z.array(objectId).optional(),

  destinations: z.array(objectId).optional(),
  startDate: z.coerce.date().optional(),
  nights: z.coerce.number().int().min(0).optional(),
  pax: z
    .object({
      adults: z.coerce.number().int().min(1).default(1),
      children: z.array(z.object({ age: z.coerce.number().int().min(0).max(17) })).optional(),
    })
    .optional(),
  foc: z.coerce.number().min(0).optional(),

  guest: z
    .object({
      salutation: z.string().optional(),
      name: z.string().optional(),
      email: z.string().email().optional().or(z.literal('')),
      location: z.string().optional(),
      nationality: z.string().optional(),
      phones: z.array(phone).optional(),
    })
    .optional(),

  comments: z.string().optional(),
  // Arrival / departure flight or train details (Trip page boxes).
  arrival: travelLeg.optional(),
  departure: travelLeg.optional(),
  owner: objectId.optional(),
  status: z.string().optional(),
});

// Update reuses the same shape, all optional.
export const updateQuerySchema = createQuerySchema.partial();
