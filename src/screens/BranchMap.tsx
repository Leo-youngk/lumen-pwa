import { useMemo } from 'react'
import { Sheet } from '@/components/Sheet'
import { useLumen } from '@/state/LumenContext'
import type { Conversation } from '@/lib/store'
import { cn } from '@/lib/cn'

interface Node {
  conversation: Conversation
  children: Node[]
}

/** Walk `branchOrigin` up to the root, guarding against a broken chain. */
function rootOf(conversation: Conversation, byId: Map<string, Conversation>): Conversation {
  let current = conversation
  const seen = new Set([current.id])
  while (current.branchOrigin) {
    const parent = byId.get(current.branchOrigin.conversationId)
    if (!parent || seen.has(parent.id)) break
    seen.add(parent.id)
    current = parent
  }
  return current
}

function buildTree(root: Conversation, all: Conversation[]): Node {
  const childrenOf = new Map<string, Conversation[]>()
  for (const conversation of all) {
    const parentId = conversation.branchOrigin?.conversationId
    if (!parentId) continue
    const list = childrenOf.get(parentId) ?? []
    list.push(conversation)
    childrenOf.set(parentId, list)
  }
  const build = (conversation: Conversation, depth: number): Node => ({
    conversation,
    children: depth > 20 ? [] : (childrenOf.get(conversation.id) ?? [])
      .sort((a, b) => a.createdAt - b.createdAt)
      .map(child => build(child, depth + 1)),
  })
  return build(root, 0)
}

export function BranchMap({ open, onClose, focusId }: { open: boolean; onClose: () => void; focusId: string | null }) {
  const { conversations, openConversation, activeId, branchConversation } = useLumen()

  const byId = useMemo(() => new Map(conversations.map(item => [item.id, item])), [conversations])
  const focus = focusId ? byId.get(focusId) : undefined
  const tree = useMemo(() => {
    if (!focus) return null
    return buildTree(rootOf(focus, byId), conversations.filter(item => {
      // Only conversations in the same lineage matter here.
      let current: Conversation | undefined = item
      const seen = new Set<string>()
      while (current) {
        if (current.id === focus.id) return true
        if (current.branchOrigin) {
          if (seen.has(current.id)) break
          seen.add(current.id)
          current = byId.get(current.branchOrigin.conversationId)
        } else {
          current = undefined
        }
      }
      return item.id === rootOf(focus, byId).id
    }))
  }, [focus, byId, conversations])

  const siblingsOf = useMemo(
    () => new Map(conversations.map(item => [item.id,
      conversations.filter(other => other.branchOrigin?.conversationId === item.id).length])),
    [conversations],
  )

  if (!focus || !tree) return null

  return (
    <Sheet open={open} title="对话分支" onClose={onClose} size="tall">
      <div className="-mx-4 pb-2">
        <p className="mb-3 px-4 text-[13px] leading-relaxed text-quiet">
          分支只继承分叉点之前的消息，父会话不会被覆盖。删除父会话不会删除分支。
        </p>
        <BranchNode
          node={tree}
          activeId={activeId}
          depth={0}
          onOpen={id => {
            openConversation(id)
            onClose()
          }}
        />
        {focus.messages.length ? (
          <button
            type="button"
            onClick={() => {
              const last = focus.messages.at(-1)
              if (last) branchConversation(focus.id, last.id)
              onClose()
            }}
            className="mx-4 mt-4 w-[calc(100%-2rem)] rounded-[14px] bg-surface py-3.5 text-center text-[15px] text-brand active:opacity-60"
          >
            从最后一条消息开新分支
          </button>
        ) : null}
        {siblingsOf.get(focus.id) ? (
          <p className="mt-3 px-4 text-[12.5px] text-quiet">
            这个会话有 {siblingsOf.get(focus.id)} 个下游分支。
          </p>
        ) : null}
      </div>
    </Sheet>
  )
}

function BranchNode({
  node,
  activeId,
  depth,
  onOpen,
}: {
  node: Node
  activeId: string | null
  depth: number
  onOpen: (id: string) => void
}) {
  const { conversation, children } = node
  return (
    <div>
      <button
        type="button"
        onClick={() => onOpen(conversation.id)}
        style={{ paddingLeft: `${16 + depth * 16}px` }}
        className={cn(
          'flex min-h-11 w-full items-center gap-2 pr-4 text-left active:bg-(--separator)',
          conversation.id === activeId && 'bg-(--separator)',
        )}
      >
        {depth > 0 ? <span aria-hidden="true" className="text-quiet">└</span> : null}
        <span className="min-w-0 flex-1 truncate text-[15px]">{conversation.title}</span>
        <span className="shrink-0 text-[12px] text-quiet">
          {conversation.branchOrigin ? '分支' : '原对话'} · {conversation.messages.length} 条
        </span>
      </button>
      {children.map(child => (
        <BranchNode key={child.conversation.id} node={child} activeId={activeId} depth={depth + 1} onOpen={onOpen} />
      ))}
    </div>
  )
}

/** How many branches would survive deleting this conversation. */
export function branchDependents(conversations: Conversation[], id: string): number {
  return conversations.filter(item => item.branchOrigin?.conversationId === id).length
}
