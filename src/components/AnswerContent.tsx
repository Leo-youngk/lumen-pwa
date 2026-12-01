import { Suspense, lazy, memo } from 'react'
import { splitAnswerContent } from '@/lib/generative'

const Markdown = lazy(() =>
  import('./Markdown').then(module => ({ default: module.Markdown })),
)
const GenerativeBlock = lazy(() =>
  import('./GenerativeBlock').then(module => ({ default: module.GenerativeBlock })),
)

export const AnswerContent = memo(function AnswerContent({ source, streaming }: { source: string; streaming: boolean }) {
  const segments = splitAnswerContent(source)
  return (
    <>
      {segments.map((segment, index) => {
        if (segment.kind === 'markdown') {
          return (
            <Suspense key={`md-${index}`} fallback={<div className="whitespace-pre-wrap">{segment.text}</div>}>
              <Markdown source={segment.text} streaming={streaming} />
            </Suspense>
          )
        }
        return (
          <Suspense key={`ui-${segment.envelope.id}-${index}`} fallback={<div className="text-[12px] text-quiet">{segment.envelope.fallback}</div>}>
            <GenerativeBlock envelope={segment.envelope} />
          </Suspense>
        )
      })}
    </>
  )
})