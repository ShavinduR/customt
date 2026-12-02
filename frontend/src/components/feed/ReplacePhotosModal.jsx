import { useEffect, useRef, useState } from 'react';
import { ImageOff, ImagePlus, Loader2, Save, X } from 'lucide-react';
import { postApi, uploadApi } from '../../api/client';
import { useCatalog } from '../../context/CatalogContext';
import { useToast } from '../../context/ToastContext';
import { Alert, Button, ErrorList, Modal } from '../ui';

const ACCEPT = ['image/png', 'image/jpeg', 'image/webp'];
const MAX_MB = 2;

/**
 * Lets a vendor give an existing post new photos (e.g. photos lost in an earlier server update) without
 * deleting it: the title, specs, size chart and the post's place in the feed stay the same.
 * Lost photos are dropped from the list; photos that still exist are kept and can be removed or re-ordered by
 * removing and adding. Saves with PATCH /api/posts/:id/images.
 */
export default function ReplacePhotosModal({ post, onClose, onSaved }) {
  const { catalog } = useCatalog();
  const toast = useToast();
  const fileRef = useRef(null);
  const maxImages = catalog?.posts?.MAX_IMAGES || 6;
  const [images, setImages] = useState([]);
  const [uploading, setUploading] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!post) return;
    const missing = new Set(post.missingImages || []);
    setImages((post.images || []).filter((url) => !missing.has(url)));
    setError(null);
  }, [post]);

  const lostCount = post?.missingImages?.length || 0;

  const addPhotos = async (fileList) => {
    const files = [...(fileList || [])];
    if (fileRef.current) fileRef.current.value = '';
    const room = maxImages - images.length;
    if (files.length > room) toast.info(`Only ${room} more photo(s) fit (maximum ${maxImages}).`);
    for (const file of files.slice(0, Math.max(0, room))) {
      if (!ACCEPT.includes(file.type)) {
        toast.error(`${file.name}: use a PNG, JPG or WEBP photo.`);
        continue;
      }
      if (file.size > MAX_MB * 1024 * 1024) {
        toast.error(`${file.name} is larger than ${MAX_MB} MB.`);
        continue;
      }
      setUploading({ name: file.name, progress: 0 });
      try {
        // eslint-disable-next-line no-await-in-loop
        const res = await uploadApi.logo(file, (progress) => setUploading({ name: file.name, progress }));
        setImages((list) => [...list, res.url].slice(0, maxImages));
      } catch (err) {
        toast.error(`${file.name}: ${err.message}`);
      }
    }
    setUploading(null);
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const res = await postApi.replaceImages(post._id, images);
      toast.success(res.message, { title: 'Photos updated' });
      onSaved?.(res.post);
      onClose();
    } catch (err) {
      setError(err);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={Boolean(post)}
      onClose={() => !saving && !uploading && onClose()}
      dismissible={!saving && !uploading}
      title="Replace photos"
      subtitle={post ? `“${post.title}” keeps its details, date and place in the feed.` : undefined}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving || Boolean(uploading)}>
            Cancel
          </Button>
          <Button icon={Save} loading={saving} disabled={images.length === 0 || Boolean(uploading)} onClick={save}>
            Save photos
          </Button>
        </>
      }
    >
      {post && (
        <div className="space-y-4">
          {lostCount > 0 && (
            <Alert tone="warning" icon={ImageOff} title={`${lostCount} photo${lostCount === 1 ? ' was' : 's were'} lost`}>
              They were removed from the list below. Add the photos again from your phone or computer, then save.
            </Alert>
          )}
          <div>
            <p className="mb-2 text-sm font-medium text-slate-700">
              Photos <span className="font-normal text-slate-400">({images.length}/{maxImages})</span>
            </p>
            <div className="flex flex-wrap gap-2">
              {images.map((url, i) => (
                <div key={url} className="relative h-24 w-24 overflow-hidden rounded-lg border border-slate-200 bg-slate-100">
                  <img src={url} alt={`Photo ${i + 1}`} className="h-full w-full object-cover" />
                  <button
                    type="button"
                    onClick={() => setImages((list) => list.filter((u) => u !== url))}
                    className="absolute right-1 top-1 rounded-full bg-white/90 p-1 text-slate-700 shadow hover:text-red-600"
                    aria-label={`Remove photo ${i + 1}`}
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
              {images.length < maxImages && (
                <button
                  type="button"
                  onClick={() => fileRef.current?.click()}
                  disabled={Boolean(uploading)}
                  className="flex h-24 w-24 flex-col items-center justify-center gap-1 rounded-lg border-2 border-dashed border-brand-300 bg-brand-50/40 text-xs font-medium text-brand-700 hover:border-brand-500"
                >
                  {uploading ? <Loader2 className="h-5 w-5 animate-spin" /> : <ImagePlus className="h-5 w-5" />}
                  {uploading ? `${uploading.progress}%` : 'Add photos'}
                </button>
              )}
            </div>
            <input ref={fileRef} type="file" multiple accept={ACCEPT.join(',')} className="hidden" onChange={(e) => addPhotos(e.target.files)} />
            <p className="mt-2 text-xs text-slate-500">PNG, JPG or WEBP, up to {MAX_MB} MB each. The first photo is the cover.</p>
          </div>
          <ErrorList error={error} />
        </div>
      )}
    </Modal>
  );
}
