import { requireSupabaseClient } from '@/src/lib/supabase';
import { sanitizeImageUrl } from '@/src/lib/validation';
import type { MenuRow } from '@/src/types';
import { uploadScopedImage } from './storageService';

export interface MenuInput {
  name: string;
  description: string;
  price: number;
  imageUrl?: string | null;
  isAvailable: boolean;
  isRecommended?: boolean;
}

export async function createMenuItem(
  umkmId: string,
  input: MenuInput
): Promise<MenuRow> {
  if (input.name.trim().length < 2) {
    throw new Error('Nama menu minimal 2 karakter.');
  }
  if (!Number.isFinite(input.price) || input.price < 0) {
    throw new Error('Harga menu tidak boleh negatif.');
  }

  const client = requireSupabaseClient();
  const { data, error } = await client
    .from('menus')
    .insert({
      umkm_id: umkmId,
      name: input.name.trim(),
      description: input.description.trim(),
      price: Math.round(input.price),
      image_url: sanitizeImageUrl(input.imageUrl) ?? null,
      is_available: input.isAvailable,
      is_recommended: Boolean(input.isRecommended),
    })
    .select('id, umkm_id, name, description, price, image_url, is_available, is_recommended, created_at')
    .single();

  if (error) {
    throw new Error(`Gagal menambahkan menu: ${error.message}`);
  }
  return data as MenuRow;
}

export async function updateMenuItem(
  menuId: string,
  input: Partial<MenuInput>
): Promise<MenuRow> {
  if (input.name !== undefined && input.name.trim().length < 2) {
    throw new Error('Nama menu minimal 2 karakter.');
  }
  if (input.price !== undefined && (!Number.isFinite(input.price) || input.price < 0)) {
    throw new Error('Harga menu tidak boleh negatif.');
  }

  const client = requireSupabaseClient();
  const { data, error } = await client
    .from('menus')
    .update({
      ...(input.name !== undefined ? { name: input.name.trim() } : {}),
      ...(input.description !== undefined
        ? { description: input.description.trim() }
        : {}),
      ...(input.price !== undefined ? { price: Math.round(input.price) } : {}),
      ...(input.imageUrl !== undefined
        ? { image_url: sanitizeImageUrl(input.imageUrl) ?? null }
        : {}),
      ...(input.isAvailable !== undefined ? { is_available: input.isAvailable } : {}),
      ...(input.isRecommended !== undefined
        ? { is_recommended: input.isRecommended }
        : {}),
    })
    .eq('id', menuId)
    .select('id, umkm_id, name, description, price, image_url, is_available, is_recommended, created_at')
    .single();

  if (error) {
    throw new Error(`Gagal memperbarui menu: ${error.message}`);
  }
  return data as MenuRow;
}

export async function deleteMenuItem(menuId: string): Promise<void> {
  const client = requireSupabaseClient();
  const { error } = await client.from('menus').delete().eq('id', menuId);
  if (error) {
    throw new Error(`Gagal menghapus menu: ${error.message}`);
  }
}

export async function uploadMenuItemImage(userId: string, file: File): Promise<string> {
  return uploadScopedImage('menu-images', userId, file);
}
