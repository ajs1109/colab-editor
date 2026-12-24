import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

// Raw HTML in the source is shown as text: react-markdown does not render it.
const styles = `
  space-y-3 break-words text-sm leading-relaxed
  [&_h1]:border-b [&_h1]:pb-1 [&_h1]:text-2xl [&_h1]:font-semibold
  [&_h2]:border-b [&_h2]:pb-1 [&_h2]:text-xl [&_h2]:font-semibold
  [&_h3]:text-lg [&_h3]:font-semibold
  [&_h4]:font-semibold [&_h5]:font-semibold [&_h6]:font-semibold
  [&_a]:text-blue-600 [&_a]:underline dark:[&_a]:text-blue-400
  [&_ul]:list-disc [&_ul]:pl-6 [&_ol]:list-decimal [&_ol]:pl-6
  [&_.contains-task-list]:list-none [&_.contains-task-list]:pl-1
  [&_blockquote]:border-l-4 [&_blockquote]:pl-4 [&_blockquote]:text-muted-foreground
  [&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_code]:py-0.5 [&_code]:text-xs
  [&_pre]:overflow-x-auto [&_pre]:rounded-md [&_pre]:bg-muted [&_pre]:p-3
  [&_pre_code]:bg-transparent [&_pre_code]:p-0
  [&_table]:block [&_table]:overflow-x-auto
  [&_th]:border [&_th]:px-3 [&_th]:py-1.5 [&_th]:font-semibold
  [&_td]:border [&_td]:px-3 [&_td]:py-1.5
  [&_img]:max-w-full
`;

export default function ReadmePreview({ source }: { source: string }) {
  return (
    <div className={styles}>
      <Markdown
        remarkPlugins={[remarkGfm]}
        components={{
          // Open links in a new tab so following one doesn't discard the form.
          a: ({ node, ...props }) => <a {...props} target="_blank" rel="noopener noreferrer" />,
        }}
      >
        {source}
      </Markdown>
    </div>
  );
}
