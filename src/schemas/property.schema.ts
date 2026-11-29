import { z } from "zod";

export const PropertySchema = z.object({
  id: z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/),
  user_id: z.string().min(1).max(128),
  name: z.string().min(1).max(100),
  home_type: z.enum(["HDB", "Condo", "Landed", "Other"]),
  address: z.object({
    postal_code: z.string().max(16),
    address_line: z.string().max(300),
    unit_number: z.string().max(40).optional(),
  }),
  created_at: z.iso.datetime(),
});

export type Property = z.infer<typeof PropertySchema>;
