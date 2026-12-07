'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { ClipboardPaste } from 'lucide-react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogDescription,
  DialogPopup,
  DialogPortal,
  DialogTitle,
} from '@/components/ui/dialog';
import { z } from 'zod';

import { unwrapError } from '@/lib/api-envelope';
import { PasteCanvasSchema, type PasteCanvasValues } from '@/lib/validations';

const SavedCanvasSchema = z.object({ data: z.object({ id: z.string() }) });

const CANCEL_CLASS = 'px-4 py-2 text-sm font-semibold text-muted-foreground transition-colors hover:text-foreground';

/**
 * Saves a canvas from pasted HTML: the fast path for assistants that only show code
 * (Gemini Canvas, ChatGPT and Claude on the web without the NeuroCards connector).
 */
export function CanvasPasteButton({ disabled = false }: { disabled?: boolean }): React.JSX.Element {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting },
  } = useForm<PasteCanvasValues>({ resolver: zodResolver(PasteCanvasSchema), defaultValues: { title: '', html: '' } });

  // Sent as a file to the upload route: Server Actions cap bodies at 1 MB and a canvas can be 2 MB.
  const save = async ({ title, html }: PasteCanvasValues): Promise<void> => {
    try {
      const body = new FormData();
      body.append('file', new File([html], 'pasted-canvas.html', { type: 'text/html' }));
      if (title) body.append('title', title);
      const response = await fetch('/api/canvases', { method: 'POST', body });
      const json: unknown = await response.json();
      const saved = SavedCanvasSchema.safeParse(json);
      if (!response.ok || !saved.success) {
        toast.error(unwrapError(json, 'Could not save the canvas'));
        return;
      }
      setOpen(false);
      reset();
      toast.success('Canvas saved');
      router.push(`/mind-maps/canvases/${saved.data.data.id}`);
    } catch {
      toast.error('Could not save the canvas');
    }
  };

  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="xl"
        disabled={disabled}
        title={disabled ? 'Canvas limit reached' : undefined}
        onClick={() => setOpen(true)}
      >
        <ClipboardPaste data-icon="inline-start" />
        Paste HTML
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogPortal>
          <DialogBackdrop />
          <DialogPopup>
            <DialogTitle>Paste HTML</DialogTitle>
            <DialogDescription>
              Copy the code your AI assistant wrote (for example Gemini Canvas → Share → Copy code) and paste it here.
            </DialogDescription>
            <form className="space-y-4" onSubmit={handleSubmit(save)}>
              <div className="space-y-2">
                <Label htmlFor="paste-canvas-title">Title (optional)</Label>
                <Input
                  id="paste-canvas-title"
                  autoComplete="off"
                  placeholder="Uses the page title if empty"
                  aria-invalid={Boolean(errors.title)}
                  {...register('title')}
                />
                {errors.title && <p className="text-body-sm text-destructive">{errors.title.message}</p>}
              </div>
              <div className="space-y-2">
                <Label htmlFor="paste-canvas-html">HTML</Label>
                <Textarea
                  id="paste-canvas-html"
                  rows={10}
                  spellCheck={false}
                  placeholder="<!DOCTYPE html>…"
                  className="max-h-72 font-mono text-body-sm"
                  aria-invalid={Boolean(errors.html)}
                  {...register('html')}
                />
                {errors.html && <p className="text-body-sm text-destructive">{errors.html.message}</p>}
              </div>
              <div className="flex items-center justify-end gap-3">
                <DialogClose className={CANCEL_CLASS}>Cancel</DialogClose>
                <Button type="submit" disabled={isSubmitting}>
                  {isSubmitting ? 'Saving…' : 'Save canvas'}
                </Button>
              </div>
            </form>
          </DialogPopup>
        </DialogPortal>
      </Dialog>
    </>
  );
}
