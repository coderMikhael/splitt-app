export function PdfViewer({ src, ariaLabel, className }: {
  src: string; ariaLabel?: string; className?: string;
}) {
  return <iframe src={src} title={ariaLabel ?? "PDF"} className={className} style={{ border: 0 }} />;
}
