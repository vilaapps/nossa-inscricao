const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5MB
const ALLOWED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
]);

/**
 * Helper client-side para realizar upload seguro via Signed Upload URLs.
 * Bloqueia arquivos SVG/executáveis e impõe limite de 5MB antes do envio.
 */
export async function uploadFileToSupabase(
  file: File,
  folder: 'banners' | 'logos' | 'contracts' | 'general' = 'general',
): Promise<string> {
  if (file.size > MAX_UPLOAD_BYTES) {
    throw new Error('O arquivo excede o tamanho máximo permitido de 5MB.');
  }

  if (!ALLOWED_MIME_TYPES.has(file.type)) {
    throw new Error(
      'Formato de arquivo não permitido. Utilize apenas JPG, PNG, WebP ou PDF.',
    );
  }

  const clerk = (window as any).Clerk;
  if (!clerk || !clerk.session) {
    throw new Error('Sessão expirada. Faça login novamente.');
  }

  const token = await clerk.session.getToken();

  const res = await fetch('/api/admin/upload-url', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      filename: file.name,
      folder,
      contentType: file.type,
      fileSize: file.size,
    }),
  });

  if (!res.ok) {
    const errorData = await res
      .json()
      .catch(() => ({ message: 'Erro ao gerar URL de upload.' }));
    throw new Error(errorData.message || 'Falha ao autorizar upload.');
  }

  const { signedUrl, publicUrl } = await res.json();

  const uploadRes = await fetch(signedUrl, {
    method: 'PUT',
    headers: {
      'Content-Type': file.type,
    },
    body: file,
  });

  if (!uploadRes.ok) {
    throw new Error(`Falha ao enviar arquivo (${uploadRes.statusText})`);
  }

  return publicUrl;
}
