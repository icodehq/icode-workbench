import { Fragment, type RefObject } from 'react'

import { BotAvatar } from '@shared/bot/BotAvatar'
import { memberAvatarState } from '@shared/bot/group-status'
import {
  highlightGroupMentionName,
  type GroupMentionCandidate,
  type GroupMentionHighlightParts,
} from '@shared/bot/group-mention-picker'
import type { CommandPickerItem } from '../command-picker'
import { mentionPathParts, type ComposerPicker as Picker } from './prompt'
import { roomMemberOffline, type ComposerRoomMember } from './room'
import type { SessionTranslate } from '@shared/session/session-status'
import { Users } from '@shared/ui/icons'

/** Orca stacks the command description under its name instead of pushing it to the row edge. */
function CommandPickerContent({ item }: { item: CommandPickerItem }) {
  const description = item.command.description
  return (
    <>
      {item.section === 'skills' ? <span className="chat-picker-icon">◆</span> : null}
      <span className="chat-picker-command">
        <span className="chat-picker-token-row">
          <span className="chat-picker-name">{item.token}</span>
          {item.command.argumentHint !== undefined && item.command.argumentHint !== '' ? (
            <span className="chat-picker-hint">{item.command.argumentHint}</span>
          ) : null}
          {item.scopeLabel !== undefined ? (
            <span className="chat-picker-scope">{item.scopeLabel}</span>
          ) : null}
        </span>
        {description !== undefined && description !== '' ? (
          <span className="chat-picker-description">{description}</span>
        ) : null}
        {item.annotation !== undefined ? (
          <span className="chat-picker-annotation" title={item.annotation}>
            {item.annotation}
          </span>
        ) : null}
      </span>
    </>
  )
}

function FilePickerContent({ path }: { path: string }) {
  const parts = mentionPathParts(path)
  return (
    <>
      <span className="chat-picker-icon">{parts.folder ? '▸' : '·'}</span>
      <span className="chat-picker-file">
        <span className="chat-picker-name">{parts.name}</span>
        {parts.parent !== '' ? <span className="chat-picker-description">{parts.parent}</span> : null}
      </span>
    </>
  )
}

function HighlightedName({ parts }: { parts: GroupMentionHighlightParts }) {
  return (
    <>
      {parts.before}
      {parts.match !== '' ? <span className="chat-picker-match">{parts.match}</span> : null}
      {parts.after}
    </>
  )
}

function MemberPickerContent({
  candidate,
  query,
  translate,
}: {
  candidate: GroupMentionCandidate<ComposerRoomMember>
  query: string
  translate: SessionTranslate
}) {
  const parts = highlightGroupMentionName(candidate.name, query)
  if (candidate.kind === 'everyone') {
    return (
      <>
        <span className="chat-picker-icon" aria-hidden="true">
          <Users className="size-3" />
        </span>
        <span className="chat-picker-member">
          <span className="chat-picker-name">@<HighlightedName parts={parts} /></span>
        </span>
      </>
    )
  }
  const member = candidate.member
  const offline = roomMemberOffline(member)
  const note = offline
    ? member.hostName.trim() !== ''
      ? translate('{host} · offline', { host: member.hostName })
      : translate('Offline')
    : null
  return (
    <>
      <BotAvatar
        shape={member.avatarShape}
        color={member.avatarColor}
        state={offline ? 'stopped' : memberAvatarState(member.presence)}
        seed={member.botId}
        className="chat-picker-avatar"
      />
      <span className="chat-picker-member">
        <span className="chat-picker-name">@<HighlightedName parts={parts} /></span>
        {note !== null ? <span className="chat-picker-description">{note}</span> : null}
      </span>
    </>
  )
}

export interface ComposerPickerProps {
  picker: Picker | null
  active: number
  commandItems: CommandPickerItem[]
  mentionItems: string[]
  memberItems?: readonly GroupMentionCandidate<ComposerRoomMember>[]
  commandLoading: boolean
  commandError: string | null
  commandLoaded: boolean
  commandHasCommands: boolean
  commandHasSkills: boolean
  mentionLoading: boolean
  mentionLoaded: boolean
  mentionError: string | null
  mentionTruncated: boolean
  listRef: RefObject<HTMLDivElement | null>
  listboxId?: string
  optionId?: (index: number) => string
  onActive: (index: number) => void
  onChoose: (index: number) => void
  translate: SessionTranslate
}

export function ComposerPicker({
  picker,
  active,
  commandItems,
  mentionItems,
  memberItems = [],
  commandLoading,
  commandError,
  commandLoaded,
  commandHasCommands,
  commandHasSkills,
  mentionLoading,
  mentionLoaded,
  mentionError,
  mentionTruncated,
  listRef,
  listboxId,
  optionId,
  onActive,
  onChoose,
  translate,
}: ComposerPickerProps) {
  if (picker === null) return null
  const selected = (index: number, length: number): boolean =>
    index === Math.min(active, length - 1)
  const label = picker.kind === 'command'
    ? translate('Commands and skills')
    : picker.kind === 'mention'
      ? translate('Mention a file')
      : translate('Mention a member')

  return (
    <div className="chat-mention chat-mention-inline" role="dialog" aria-label={label} data-composer-picker="">
      {picker.kind === 'command' && (commandLoading || !commandLoaded) && commandItems.length === 0 ? (
        <div className="chat-mention-empty">{translate('Loading commands…')}</div>
      ) : null}
      {picker.kind === 'command' && commandError !== null ? (
        <div className="chat-mention-empty chat-card-error">{commandError}</div>
      ) : null}
      {picker.kind === 'command' && commandLoaded && commandError === null && commandItems.length === 0 ? (
        <div className="chat-mention-empty">
          {picker.query === ''
            ? translate('No commands available.')
            : translate('No matching commands.')}
        </div>
      ) : null}
      {picker.kind === 'mention' && (!mentionLoaded || mentionLoading) && mentionItems.length === 0 ? (
        <div className="chat-mention-empty">{translate('Loading files…')}</div>
      ) : null}
      {picker.kind === 'mention' && mentionError !== null ? (
        <div className="chat-mention-empty chat-card-error">{mentionError}</div>
      ) : null}
      {picker.kind === 'mention' && mentionTruncated ? (
        <div className="chat-mention-note">{translate('Index truncated to 5,000 files.')}</div>
      ) : null}
      {picker.kind === 'mention' && mentionLoaded && !mentionLoading && mentionError === null && mentionItems.length === 0 ? (
        <div className="chat-mention-empty">{translate('No matching files.')}</div>
      ) : null}
      {picker.kind === 'member' && memberItems.length === 0 ? (
        <div className="chat-mention-empty">{translate('No matching member')}</div>
      ) : null}
      {picker.kind === 'command' && commandItems.length > 0 ? (
        <div
          className="chat-mention-list"
          role="listbox"
          ref={listRef}
          id={listboxId}
          aria-label={translate('Commands and skills')}
        >
          {commandItems.map((item, index) => (
            <Fragment key={item.id}>
              {commandHasSkills &&
              commandHasCommands &&
              item.section === 'commands' &&
              commandItems[index - 1]?.section !== 'commands' ? (
                <div className="chat-picker-group">{translate('Commands')}</div>
              ) : null}
              {commandHasSkills &&
              item.section === 'skills' &&
              commandItems[index - 1]?.section !== 'skills' ? (
                <div className="chat-picker-group">{translate('Skills')}</div>
              ) : null}
              <button
                type="button"
                role="option"
                id={optionId?.(index)}
                aria-selected={selected(index, commandItems.length)}
                data-picker-index={index}
                onMouseDown={(event) => event.preventDefault()}
                onMouseEnter={() => onActive(index)}
                onClick={() => onChoose(index)}
              >
                <CommandPickerContent item={item} />
              </button>
            </Fragment>
          ))}
        </div>
      ) : null}
      {picker.kind === 'mention' && mentionItems.length > 0 ? (
        <div
          className="chat-mention-list"
          role="listbox"
          ref={listRef}
          id={listboxId}
          aria-label={translate('Mention a file')}
        >
          {mentionItems.map((path, index) => (
            <button
              key={path}
              type="button"
              role="option"
              id={optionId?.(index)}
              aria-selected={selected(index, mentionItems.length)}
              data-picker-index={index}
              onMouseDown={(event) => event.preventDefault()}
              onMouseEnter={() => onActive(index)}
              onClick={() => onChoose(index)}
            >
              <FilePickerContent path={path} />
            </button>
          ))}
        </div>
      ) : null}
      {picker.kind === 'member' && memberItems.length > 0 ? (
        <div
          className="chat-mention-list"
          role="listbox"
          ref={listRef}
          id={listboxId}
          aria-label={translate('Mention a member')}
        >
          {memberItems.map((candidate, index) => {
            const offline = candidate.kind === 'member' && roomMemberOffline(candidate.member)
            return (
              <button
                key={candidate.id}
                type="button"
                role="option"
                id={optionId?.(index)}
                aria-selected={selected(index, memberItems.length)}
                data-picker-index={index}
                data-member-id={candidate.kind === 'member' ? candidate.id : undefined}
                data-offline={offline ? '' : undefined}
                className={offline ? 'is-offline' : undefined}
                onMouseDown={(event) => event.preventDefault()}
                onMouseEnter={() => onActive(index)}
                onClick={() => onChoose(index)}
              >
                <MemberPickerContent
                  candidate={candidate}
                  query={picker.kind === 'member' ? picker.query : ''}
                  translate={translate}
                />
              </button>
            )
          })}
        </div>
      ) : null}
    </div>
  )
}
