// Envio de arquivo no Android/iOS, do jeito que a documentação do Expo SDK 58 mostra:
// File do expo-file-system dentro de um FormData, enviado com o fetch do expo.
import { fetch as expoFetch } from 'expo/fetch';
import { File } from 'expo-file-system';

import { api, type Settings, type UploadedFile } from './api';
import type { PickedFile } from './brain/types';

export async function uploadFile(settings: Settings, asset: PickedFile): Promise<UploadedFile> {
  const form = new FormData();
  form.append('file', new File(asset.uri) as unknown as Blob, asset.name);
  form.append('filename', asset.name); // o nome original (a cópia no cache pode ter outro nome)
  return api.upload(settings, form, expoFetch as unknown as Parameters<typeof api.upload>[2]);
}
