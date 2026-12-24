import { Copy, Download } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/use-toast';

export const copyText = (text: string) =>
  navigator.clipboard.writeText(text).then(
    () => void toast({ title: 'Copied' }),
    () => void toast({ variant: 'destructive', title: 'Could not copy', description: 'Download the text instead.' })
  );

export function downloadText(text: string, fileName: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
  URL.revokeObjectURL(url);
}

/** Ways to take a text elsewhere before it is gone. */
export function CopyText({ text, fileName }: { text: string; fileName: string }) {
  return (
    <>
      <Button variant="outline" onClick={() => void copyText(text)}>
        <Copy className="mr-2 h-4 w-4" aria-hidden /> Copy text
      </Button>
      <Button variant="outline" onClick={() => downloadText(text, fileName)}>
        <Download className="mr-2 h-4 w-4" aria-hidden /> Download
      </Button>
    </>
  );
}
