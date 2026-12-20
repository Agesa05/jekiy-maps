import { requireSupabaseClient } from '@/src/lib/supabase';
import { validateImageFile } from '@/src/lib/validation';

export type StorageBucket = 'umkm-images' | 'menu-images' | 'profile-images';

const EXTENSION_BY_MIME: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

/**
 * Uploads an image to the caller's user-scoped directory (<userId>/<uuid>.<ext>)
 * inside the specified Supabase Storage bucket, enforcing client-side size/MIME
 * checks alongside server-side bucket & RLS policies.
 */
export async function uploadScopedImage(
  bucket: StorageBucket,
  userId: string,
  file: File
): Promise<string> {
  const validationError = validateImageFile(file);
  if (validationError) {
    throw new Error(validationError);
  }

  const supabase = requireSupabaseClient();
  const ext = EXTENSION_BY_MIME[file.type] ?? 'jpg';
  const uniqueId =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  const objectPath = `${userId}/${uniqueId}.${ext}`;

  const { error: uploadError } = await supabase.storage
    .from(bucket)
    .upload(objectPath, file, {
      cacheControl: '3600',
      contentType: file.type,
      upsert: false,
    });

  if (uploadError) {
    throw new Error(`Gagal mengunggah gambar: ${uploadError.message}`);
  }

  const { data } = supabase.storage.from(bucket).getPublicUrl(objectPath);
  if (!data?.publicUrl) {
    throw new Error('Gagal mendapatkan URL publik gambar.');
  }

  return data.publicUrl;
}
