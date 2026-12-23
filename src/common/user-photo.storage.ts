import {
  BadRequestException,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { PrismaService } from '../prisma/prisma.service.js';

export const USER_PHOTO_MAX_BYTES = 5 * 1024 * 1024;
const USER_PHOTO_TYPES: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

export interface UploadedUserPhoto {
  buffer: Buffer;
  mimetype: string;
  size: number;
}

function resolveSafePhotoPath(photoPath: string): string {
  const storageRoot = resolve(process.cwd(), 'storage');
  const absolutePath = resolve(storageRoot, photoPath);
  const storageRelativePath = relative(storageRoot, absolutePath);
  if (
    storageRelativePath === '..' ||
    storageRelativePath.startsWith(`..${sep}`) ||
    isAbsolute(storageRelativePath)
  ) {
    throw new InternalServerErrorException(
      'The stored profile photo path is invalid',
    );
  }
  return absolutePath;
}

async function deleteStoredPhotoQuietly(photoPath: string): Promise<void> {
  const absolutePath = resolveSafePhotoPath(photoPath);
  try {
    await unlink(absolutePath);
  } catch (error) {
    if (
      !(error instanceof Error && 'code' in error && error.code === 'ENOENT')
    ) {
      throw new InternalServerErrorException(
        'The photo was updated, but its previous stored file could not be deleted',
      );
    }
  }
}

export async function saveUserProfilePhoto(
  prisma: PrismaService,
  userId: string,
  photo: UploadedUserPhoto | undefined,
  photoUrlPrefix: string,
): Promise<{ success: true; photoUrl: string }> {
  if (!photo?.buffer?.length) {
    throw new BadRequestException('Select a profile photo');
  }
  const extension = USER_PHOTO_TYPES[photo.mimetype];
  if (!extension) {
    throw new BadRequestException(
      'The profile photo must be JPEG, PNG or WebP',
    );
  }
  if (photo.size > USER_PHOTO_MAX_BYTES) {
    throw new BadRequestException('The profile photo must be smaller than 5 MB');
  }

  const user = await prisma.user.findFirst({
    where: { id: userId, deletedAt: null },
    select: { id: true, profilePhotoPath: true },
  });
  if (!user) throw new NotFoundException('User not found');

  const relativePath = `user-photos/${userId}-${Date.now()}.${extension}`;
  const absolutePath = join(process.cwd(), 'storage', relativePath);
  await mkdir(dirname(absolutePath), { recursive: true });
  await writeFile(absolutePath, photo.buffer);

  const updated = await prisma.user.update({
    where: { id: userId },
    data: { profilePhotoPath: relativePath },
    select: { updatedAt: true },
  });

  if (user.profilePhotoPath) {
    await deleteStoredPhotoQuietly(user.profilePhotoPath).catch(() => undefined);
  }

  return {
    success: true,
    photoUrl: `${photoUrlPrefix}?v=${updated.updatedAt.getTime()}`,
  };
}

export async function deleteUserProfilePhoto(
  prisma: PrismaService,
  userId: string,
): Promise<{ success: true }> {
  const user = await prisma.user.findFirst({
    where: { id: userId, deletedAt: null },
    select: { id: true, profilePhotoPath: true },
  });
  if (!user) throw new NotFoundException('User not found');
  if (!user.profilePhotoPath) return { success: true };

  const absolutePath = resolveSafePhotoPath(user.profilePhotoPath);

  await prisma.user.update({
    where: { id: userId },
    data: { profilePhotoPath: null },
  });
  try {
    await unlink(absolutePath);
  } catch (error) {
    if (
      !(error instanceof Error && 'code' in error && error.code === 'ENOENT')
    ) {
      throw new InternalServerErrorException(
        'The photo was removed from the ID card, but its stored file could not be deleted',
      );
    }
  }
  return { success: true };
}

export async function loadUserProfilePhoto(
  prisma: PrismaService,
  userId: string,
): Promise<{ buffer: Buffer; contentType: string }> {
  const user = await prisma.user.findFirst({
    where: { id: userId, deletedAt: null },
    select: { profilePhotoPath: true },
  });
  if (!user?.profilePhotoPath) {
    throw new NotFoundException('User profile photo not found');
  }
  const extension = user.profilePhotoPath.split('.').pop();
  const contentType =
    extension === 'png'
      ? 'image/png'
      : extension === 'webp'
        ? 'image/webp'
        : 'image/jpeg';
  const buffer = await readFile(
    join(process.cwd(), 'storage', user.profilePhotoPath),
  );
  return { buffer, contentType };
}
