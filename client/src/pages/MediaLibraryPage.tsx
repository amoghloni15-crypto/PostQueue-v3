import React, { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Upload,
  FolderPlus,
  Folder,
  Search,
  Star,
  Trash2,
  Film,
  X,
  CheckSquare,
  FolderInput,
  AlertTriangle,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { api, getStoredToken } from '../lib/api';
import { Badge, Button, Card, EmptyState, Input, Modal, Select } from '../components/ui/Primitives';

interface UploadTask {
  id: string;
  file: File;
  progress: number;
  status: 'queued' | 'uploading' | 'done' | 'error' | 'cancelled';
  error?: string;
  xhr?: XMLHttpRequest;
}

export const MediaLibraryPage: React.FC = () => {
  const { resolvedAccountId, toast } = useApp();
  const qc = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [selectedFolderId, setSelectedFolderId] = useState<string>('');
  const [filter, setFilter] = useState('all');
  const [sort, setSort] = useState('recent');
  const [search, setSearch] = useState('');
  const [concurrency, setConcurrency] = useState(2);
  const [uploadTasks, setUploadTasks] = useState<UploadTask[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [folderName, setFolderName] = useState('');
  const [previewAsset, setPreviewAsset] = useState<Record<string, unknown> | null>(null);
  const [moveTargetFolder, setMoveTargetFolder] = useState('');
  const [dragOver, setDragOver] = useState(false);

  const foldersQuery = useQuery({
    queryKey: ['folders', resolvedAccountId],
    enabled: Boolean(resolvedAccountId),
    queryFn: () => api.get<Array<Record<string, unknown>>>('/api/folders', resolvedAccountId!),
  });

  const mediaQuery = useQuery({
    queryKey: ['media', resolvedAccountId, selectedFolderId, filter, sort, search],
    enabled: Boolean(resolvedAccountId),
    queryFn: () => {
      const qs = new URLSearchParams();
      if (selectedFolderId) qs.set('folderId', selectedFolderId);
      if (filter !== 'all') qs.set('filter', filter);
      if (sort) qs.set('sort', sort);
      if (search.trim()) qs.set('search', search.trim());
      qs.set('pageSize', '100');
      return api.get<{ items: Array<Record<string, unknown>>; total: number }>(
        `/api/media?${qs.toString()}`,
        resolvedAccountId!
      );
    },
  });

  const folders = foldersQuery.data || [];
  const assets = mediaQuery.data?.items || [];

  const startUploads = (files: FileList | File[]) => {
    if (!resolvedAccountId) {
      toast('Connect or select an Instagram account first', 'error');
      return;
    }
    const videoFiles = Array.from(files).filter((f) => f.type.startsWith('video/'));
    if (!videoFiles.length) return;

    const newTasks: UploadTask[] = videoFiles.map((file) => ({
      id: Math.random().toString(36).slice(2),
      file,
      progress: 0,
      status: 'queued',
    }));
    setUploadTasks((prev) => [...newTasks, ...prev]);

    // Concurrency-limited uploader
    let cursor = 0;
    const runNext = () => {
      if (cursor >= newTasks.length) return;
      const task = newTasks[cursor++];
      uploadOne(task).finally(runNext);
    };
    for (let i = 0; i < Math.min(concurrency, newTasks.length); i++) {
      runNext();
    }
  };

  const uploadOne = (task: UploadTask): Promise<void> => {
    return new Promise((resolve) => {
      const xhr = new XMLHttpRequest();
      const fd = new FormData();
      fd.append('video', task.file);
      if (selectedFolderId) fd.append('folderId', selectedFolderId);

      setUploadTasks((prev) =>
        prev.map((t) => (t.id === task.id ? { ...t, status: 'uploading', xhr } : t))
      );

      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable) {
          const pct = Math.round((ev.loaded / ev.total) * 100);
          setUploadTasks((prev) =>
            prev.map((t) => (t.id === task.id ? { ...t, progress: pct } : t))
          );
        }
      };

      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          setUploadTasks((prev) =>
            prev.map((t) => (t.id === task.id ? { ...t, status: 'done', progress: 100 } : t))
          );
          void qc.invalidateQueries({ queryKey: ['media'] });
          void qc.invalidateQueries({ queryKey: ['folders'] });
        } else {
          let msg = `HTTP ${xhr.status}`;
          try {
            const parsed = JSON.parse(xhr.responseText);
            if (parsed.error) msg = parsed.error;
          } catch {
            // ignore
          }
          setUploadTasks((prev) =>
            prev.map((t) => (t.id === task.id ? { ...t, status: 'error', error: msg } : t))
          );
        }
        resolve();
      };

      xhr.onerror = () => {
        setUploadTasks((prev) =>
          prev.map((t) => (t.id === task.id ? { ...t, status: 'error', error: 'Network error' } : t))
        );
        resolve();
      };

      xhr.onabort = () => {
        setUploadTasks((prev) =>
          prev.map((t) => (t.id === task.id ? { ...t, status: 'cancelled' } : t))
        );
        resolve();
      };

      xhr.open('POST', '/api/media/upload');
      const token = getStoredToken();
      if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);
      if (resolvedAccountId) xhr.setRequestHeader('X-Account-ID', String(resolvedAccountId));
      xhr.send(fd);
    });
  };

  const createFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resolvedAccountId || !folderName.trim()) return;
    try {
      await api.post('/api/folders', { name: folderName.trim() }, resolvedAccountId);
      toast(`Folder "${folderName.trim()}" created`, 'success');
      setFolderName('');
      setNewFolderOpen(false);
      void qc.invalidateQueries({ queryKey: ['folders'] });
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  };

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const bulkMove = async () => {
    if (!resolvedAccountId || !selectedIds.size) return;
    await api.post(
      '/api/media/bulk-move',
      { assetIds: Array.from(selectedIds), folderId: moveTargetFolder || null },
      resolvedAccountId
    );
    toast(`Moved ${selectedIds.size} video(s)`, 'success');
    setSelectedIds(new Set());
    void qc.invalidateQueries({ queryKey: ['media'] });
    void qc.invalidateQueries({ queryKey: ['folders'] });
  };

  const bulkDelete = async (force = false) => {
    if (!resolvedAccountId || !selectedIds.size) return;
    const res = await api.post<{
      deleted: string[];
      blocked: Array<{ id: string; name: string; activeScheduledCount: number }>;
    }>(
      '/api/media/bulk-delete',
      { assetIds: Array.from(selectedIds), deleteFromCloudinary: true, force },
      resolvedAccountId
    );
    if (res.blocked.length > 0) {
      toast(
        `${res.blocked.length} video(s) skipped because they are referenced by active scheduled posts`,
        'error'
      );
    } else {
      toast(`Deleted ${res.deleted.length} video(s)`, 'info');
    }
    setSelectedIds(new Set());
    void qc.invalidateQueries({ queryKey: ['media'] });
    void qc.invalidateQueries({ queryKey: ['folders'] });
  };

  const toggleFavorite = async (asset: Record<string, unknown>) => {
    if (!resolvedAccountId) return;
    await api.patch(
      `/api/media/${asset.id}`,
      { isFavorite: !asset.isFavorite },
      resolvedAccountId
    );
    void qc.invalidateQueries({ queryKey: ['media'] });
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-[20px] font-semibold text-text">Media Library</h2>
          <p className="text-[13px] text-text2">
            Organize Reels into folders, track usage history, and upload directly to Cloudinary.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Select
            aria-label="Upload concurrency"
            value={String(concurrency)}
            onChange={(e) => setConcurrency(parseInt(e.target.value, 10))}
          >
            <option value="1">1 upload at a time</option>
            <option value="2">2 concurrent uploads</option>
            <option value="4">4 concurrent uploads</option>
          </Select>
          <Button variant="secondary" onClick={() => setNewFolderOpen(true)}>
            <FolderPlus className="h-4 w-4" />
            New Folder
          </Button>
          <Button variant="primary" onClick={() => fileInputRef.current?.click()}>
            <Upload className="h-4 w-4" />
            Upload Videos
          </Button>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept="video/mp4,video/quicktime,video/mov"
            className="hidden"
            onChange={(e) => e.target.files && startUploads(e.target.files)}
          />
        </div>
      </div>

      {/* Drag & drop upload zone */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          if (e.dataTransfer.files.length) startUploads(e.dataTransfer.files);
        }}
        onClick={() => fileInputRef.current?.click()}
        className={`cursor-pointer rounded-[12px] border-2 border-dashed px-6 py-7 text-center transition-colors ${
          dragOver
            ? 'border-accent bg-accent-subtle'
            : 'border-border bg-surface hover:border-accent/50'
        }`}
      >
        <Upload className="mx-auto mb-2 h-6 w-6 text-muted" />
        <div className="text-[13px] font-medium text-text">
          Drop Reels here or click to browse (MP4, MOV)
        </div>
        <div className="mt-0.5 text-[12px] text-muted">
          {selectedFolderId
            ? `Uploading into selected folder`
            : 'Uploading to account library (select a folder below to organize)'}
        </div>
      </div>

      {/* Upload progress queue */}
      {uploadTasks.length > 0 && (
        <Card className="p-4 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[13px] font-semibold text-text">
              Uploads ({uploadTasks.filter((t) => t.status === 'done').length}/{uploadTasks.length} complete)
            </span>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setUploadTasks([])}
            >
              Clear
            </Button>
          </div>
          <div className="max-h-40 space-y-1.5 overflow-y-auto">
            {uploadTasks.map((t) => (
              <div
                key={t.id}
                className="flex items-center justify-between gap-3 rounded-[8px] bg-surface2 px-3 py-1.5 text-[12px]"
              >
                <span className="truncate flex-1 text-text">{t.file.name}</span>
                {t.status === 'uploading' && (
                  <div className="flex items-center gap-2">
                    <span className="tabular-nums text-accent">{t.progress}%</span>
                    <button
                      onClick={() => t.xhr?.abort()}
                      className="text-muted hover:text-error"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}
                {t.status === 'done' && <Badge tone="success">Uploaded</Badge>}
                {t.status === 'error' && (
                  <div className="flex items-center gap-2">
                    <span className="text-error">{t.error}</span>
                    <Button size="sm" variant="secondary" onClick={() => void uploadOne(t)}>
                      Retry
                    </Button>
                  </div>
                )}
                {t.status === 'queued' && <Badge tone="neutral">Queued</Badge>}
                {t.status === 'cancelled' && <Badge tone="neutral">Cancelled</Badge>}
              </div>
            ))}
          </div>
        </Card>
      )}

      {/* Folder strip */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          onClick={() => setSelectedFolderId('')}
          className={`inline-flex items-center gap-1.5 rounded-[8px] border px-3 py-1.5 text-[12px] font-medium transition-colors ${
            selectedFolderId === ''
              ? 'border-accent bg-accent-subtle text-accent'
              : 'border-border bg-surface text-text2 hover:bg-surface2'
          }`}
        >
          <Film className="h-3.5 w-3.5" />
          All Videos
        </button>
        {folders.map((f) => (
          <button
            key={String(f.id)}
            onClick={() => setSelectedFolderId(String(f.id))}
            className={`inline-flex items-center gap-1.5 rounded-[8px] border px-3 py-1.5 text-[12px] font-medium transition-colors ${
              selectedFolderId === String(f.id)
                ? 'border-accent bg-accent-subtle text-accent'
                : 'border-border bg-surface text-text2 hover:bg-surface2'
            }`}
          >
            <Folder className="h-3.5 w-3.5" />
            <span>{String(f.name)}</span>
            <span className="text-muted tabular-nums">({String(f.videoCount || 0)})</span>
          </button>
        ))}
      </div>

      {/* Filters & Search */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-64">
            <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted" />
            <Input
              className="pl-8"
              placeholder="Search videos…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <Select value={filter} onChange={(e) => setFilter(e.target.value)}>
            <option value="all">All Status</option>
            <option value="unused">Unused</option>
            <option value="used">Used / Published</option>
            <option value="scheduled">Scheduled</option>
            <option value="failed">Failed</option>
            <option value="favorites">Favorites</option>
            <option value="recent">Recently Uploaded (7d)</option>
          </Select>
          <Select value={sort} onChange={(e) => setSort(e.target.value)}>
            <option value="recent">Newest First</option>
            <option value="least_published">Least Published</option>
            <option value="most_published">Most Published</option>
            <option value="name_asc">Name (A-Z)</option>
          </Select>
        </div>

        {selectedIds.size > 0 && (
          <div className="flex flex-wrap items-center gap-2 rounded-[8px] border border-accent/30 bg-accent-subtle px-3 py-1.5">
            <CheckSquare className="h-4 w-4 text-accent" />
            <span className="text-[12px] font-medium text-accent tabular-nums">
              {selectedIds.size} selected
            </span>
            <Select
              value={moveTargetFolder}
              onChange={(e) => setMoveTargetFolder(e.target.value)}
              className="h-7 text-[12px]"
            >
              <option value="">Move to folder…</option>
              {folders.map((f) => (
                <option key={String(f.id)} value={String(f.id)}>
                  {String(f.name)}
                </option>
              ))}
            </Select>
            <Button size="sm" variant="secondary" onClick={() => void bulkMove()}>
              <FolderInput className="h-3.5 w-3.5" />
              Move
            </Button>
            <Button size="sm" variant="danger" onClick={() => void bulkDelete(false)}>
              <Trash2 className="h-3.5 w-3.5" />
              Delete
            </Button>
          </div>
        )}
      </div>

      {/* Video grid */}
      {assets.length === 0 ? (
        <EmptyState
          icon={<Film className="h-5 w-5" />}
          title="No videos match your filters"
          description="Upload Reels above or adjust your folder and status filters."
        />
      ) : (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6">
          {assets.map((asset) => {
            const id = String(asset.id);
            const checked = selectedIds.has(id);
            const pubCount = Number(asset.published_count || 0);
            const schedCount = Number(asset.scheduled_count || 0);
            return (
              <Card
                key={id}
                className={`overflow-hidden transition-colors ${
                  checked ? 'border-accent ring-1 ring-accent' : ''
                }`}
              >
                <div
                  className="relative aspect-[9/14] bg-surface2 cursor-pointer"
                  onClick={() => setPreviewAsset(asset)}
                >
                  {asset.thumbnail_url ? (
                    <img
                      src={String(asset.thumbnail_url)}
                      alt={String(asset.name)}
                      loading="lazy"
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <video
                      src={String(asset.cloudinary_url)}
                      muted
                      preload="metadata"
                      className="h-full w-full object-cover"
                    />
                  )}
                  <input
                    type="checkbox"
                    checked={checked}
                    onClick={(e) => e.stopPropagation()}
                    onChange={() => toggleSelect(id)}
                    className="absolute left-2 top-2 h-4 w-4 accent-[#174C3C]"
                  />
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      void toggleFavorite(asset);
                    }}
                    className="absolute right-2 top-2 rounded-full bg-black/45 p-1 text-white"
                  >
                    <Star
                      className={`h-3.5 w-3.5 ${
                        asset.isFavorite ? 'fill-yellow-400 text-yellow-400' : ''
                      }`}
                    />
                  </button>
                  <div className="absolute bottom-1.5 left-1.5 flex gap-1">
                    {pubCount === 0 && schedCount === 0 && <Badge tone="neutral">Unused</Badge>}
                    {schedCount > 0 && <Badge tone="accent">{schedCount} sched</Badge>}
                    {pubCount > 0 && <Badge tone="success">{pubCount} posted</Badge>}
                  </div>
                </div>
                <div className="p-2.5">
                  <div className="truncate text-[12px] font-medium text-text" title={String(asset.name)}>
                    {String(asset.name)}
                  </div>
                  <div className="mt-0.5 flex items-center justify-between text-[11px] text-muted tabular-nums">
                    <span>{asset.folder_name ? String(asset.folder_name) : 'Unfiled'}</span>
                    <span>
                      {asset.file_size
                        ? `${(Number(asset.file_size) / 1024 / 1024).toFixed(1)} MB`
                        : ''}
                    </span>
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {/* New folder modal */}
      <Modal open={newFolderOpen} onOpenChange={setNewFolderOpen} title="Create Media Folder">
        <form onSubmit={createFolder} className="space-y-3">
          <div>
            <label className="mb-1 block text-[12px] font-medium text-text2">Folder Name</label>
            <Input
              value={folderName}
              onChange={(e) => setFolderName(e.target.value)}
              placeholder="SkinLuxe Reels"
              required
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setNewFolderOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary">
              Create Folder
            </Button>
          </div>
        </form>
      </Modal>

      {/* Video preview modal */}
      <Modal
        open={Boolean(previewAsset)}
        onOpenChange={(o) => !o && setPreviewAsset(null)}
        title={String(previewAsset?.name || 'Video Preview')}
        maxWidthClass="max-w-xl"
      >
        {previewAsset && (
          <div className="space-y-4">
            <video
              src={String(previewAsset.cloudinary_url)}
              controls
              className="max-h-[360px] w-full rounded-[8px] bg-black"
            />
            <div className="grid grid-cols-2 gap-3 text-[12px]">
              <div className="rounded-[8px] bg-surface2 p-2.5">
                <div className="text-muted">Usage Count</div>
                <div className="font-semibold text-text tabular-nums">
                  {String(previewAsset.usage_count || 0)} time(s)
                </div>
              </div>
              <div className="rounded-[8px] bg-surface2 p-2.5">
                <div className="text-muted">Last Published</div>
                <div className="font-semibold text-text tabular-nums">
                  {previewAsset.last_published_at
                    ? String(previewAsset.last_published_at).slice(0, 16)
                    : 'Never'}
                </div>
              </div>
            </div>
            {Number(previewAsset.scheduled_count || 0) > 0 && (
              <div className="flex items-center gap-2 rounded-[8px] border border-warning/30 bg-warning/10 p-2.5 text-[12px] text-warning">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                Referenced by {String(previewAsset.scheduled_count)} active scheduled post(s).
              </div>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
};
