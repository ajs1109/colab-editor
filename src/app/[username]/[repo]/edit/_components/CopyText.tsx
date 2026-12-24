import { Copy, Download } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/use-toast';

/** Ways to take a text elsewhere before it is gone. */
export function CopyText({ text, fileName }: { text: string; fileName: string }) {
  const { toast } = useToast();

  const copy = () =>
    navigator.clipboard.writeText(text).then(
      () => toast({ title: 'Copied' }),
      () => toast({ variant: 'destructive', title: 'Could not copy', description: 'Download the text instead.' })
    );

  const download = () => {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <>
      <Button variant="outline" onClick={copy}>
        <Copy className="mr-2 h-4 w-4" aria-hidden /> Copy text
      </Button>
      <Button variant="outline" onClick={download}>
        <Download className="mr-2 h-4 w-4" aria-hidden /> Download
      </Button>
    </>
  );
}
