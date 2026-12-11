import { repo } from '@/lib/data';
import { currentFactoryActor } from '@/lib/factory/auth';
import { isFactoryJob } from '@/lib/factory/steps';
import { createUploadUrl, isBucketKey, putFile, resolveFileUrl } from '@/lib/storage';
import { isSupabaseConfigured } from '@/lib/supabase';

/**
 * The factory uploads a finished photo for one of ITS jobs.
 *
 * Same three steps as the staff upload (api/upload/sign — and the same reason:
 * Vercel caps a request body at ~4.5 MB, so the bytes go straight to storage),
 * behind the factory's cookie instead of the admin one, and only for an order
 * the factory may see. Pictures only: `createUploadUrl` / `putFile` hold it to
 * the artwork list and the size limit.
 *
 *   POST json { name, size, type } -> { uploadUrl, fileUrl, fileName }   (409 when there's no bucket: local)
 *   POST multipart file            -> { fileUrl, fileName, previewUrl }  (local only)
 *   PUT  json { fileUrl }          -> { previewUrl }
 *
 * This stores a file and nothing else. Putting it on the order is
 * `attachFactoryPhoto` (app/factory/actions.ts), which checks the job again.
 */

async function gate(id: string): Promise<Response | null> {
  if (!(await currentFactoryActor())) return Response.json({ error: 'Sign in to the factory dashboard again.' }, { status: 401 });
  const order = await repo.getOrderRow(id);
  if (!order || !isFactoryJob(order)) return Response.json({ error: 'That job is not on your dashboard.' }, { status: 404 });
  return null;
}

const isImage = (type: string) => /^image\/(jpeg|png|webp|heic|heif)$/i.test(type);

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const refused = await gate((await ctx.params).id);
  if (refused) return refused;

  if ((req.headers.get('content-type') ?? '').includes('multipart/form-data')) {
    // The no-bucket (local) path. With a bucket the bytes never come through here.
    if (isSupabaseConfigured()) return Response.json({ error: 'Upload directly to storage.' }, { status: 400 });
    const file = (await req.formData()).get('file');
    if (!(file instanceof File)) return Response.json({ error: 'No file provided.' }, { status: 400 });
    if (!isImage(file.type)) return Response.json({ error: 'Photos only (JPG, PNG or WebP).' }, { status: 400 });
    try {
      const stored = await putFile(file, 'artwork');
      return Response.json({ ...stored, previewUrl: await resolveFileUrl(stored.fileUrl) });
    } catch (e) {
      return Response.json({ error: (e as Error).message }, { status: 400 });
    }
  }

  if (!isSupabaseConfigured()) return Response.json({ error: 'not-configured' }, { status: 409 });
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: 'Expected a JSON body.' }, { status: 400 });
  }
  const { name, size, type } = (body ?? {}) as { name?: unknown; size?: unknown; type?: unknown };
  if (typeof name !== 'string' || typeof size !== 'number' || typeof type !== 'string') {
    return Response.json({ error: 'Expected { name, size, type }.' }, { status: 400 });
  }
  if (!isImage(type)) return Response.json({ error: 'Photos only (JPG, PNG or WebP).' }, { status: 400 });
  try {
    return Response.json(await createUploadUrl({ name, size, type }, 'artwork'));
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 400 });
  }
}

export async function PUT(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const refused = await gate((await ctx.params).id);
  if (refused) return refused;
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: 'Expected a JSON body.' }, { status: 400 });
  }
  const { fileUrl } = (body ?? {}) as { fileUrl?: unknown };
  // Only ever sign a key in our own bucket.
  if (typeof fileUrl !== 'string' || !isBucketKey(fileUrl)) return Response.json({ error: 'Expected a bucket key.' }, { status: 400 });
  return Response.json({ previewUrl: await resolveFileUrl(fileUrl) });
}
