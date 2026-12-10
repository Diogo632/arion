// Envio de arquivo no navegador (teste no PC): o seletor devolve um File do próprio navegador.
// No celular o Metro usa upload.native.ts no lugar deste arquivo.

import { api, type Settings, type UploadedFile } from './api';
import type { PickedFile } from './brain/types';

export async function uploadFile(settings: Settings, asset: PickedFile): Promise<UploadedFile> {
  const form = new FormData();
  const blob = asset.file ?? (await (await fetch(asset.uri)).blob());
  form.append('file', blob, asset.name);
  form.append('filename', asset.name);
  return api.upload(settings, form);
}
