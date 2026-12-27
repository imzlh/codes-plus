<template>
  <Teleport to="body" :disabled="inline">
    <Transition :css="false" @before-enter="prepare" @leave="leave">
      <slot />
    </Transition>
  </Teleport>
</template>

<script setup lang="ts">
const props = defineProps<{
  kind: 'menu' | 'dialog' | 'detail' | 'preview' | 'layer'
  inline?: boolean
}>()

function prepare(element: Element): void {
  element.setAttribute('data-overlay', props.kind)
}

function leave(element: Element, done: () => void): void {
  // A native dialog closes immediately, restoring focus to its trigger. Only
  // the visual layer should survive until the fade finishes, never its controls.
  element.setAttribute('inert', '')
  element.setAttribute('data-leaving', '')
  const fade = element.getAnimations().find(animation =>
    'transitionProperty' in animation && animation.transitionProperty === 'opacity',
  )
  if (fade) void fade.finished.then(done, done)
  else done()
}
</script>

<style>
[data-overlay][data-leaving],
dialog[data-overlay][data-leaving]::backdrop {
  pointer-events: none;
}

@media (prefers-reduced-motion: no-preference) {
  [data-overlay], dialog[data-overlay]::backdrop {
    transition: opacity 145ms ease-out, translate 165ms cubic-bezier(.2,.75,.25,1), scale 165ms cubic-bezier(.2,.75,.25,1);
    @starting-style { opacity: 0; }
  }

  /* Floating UI owns transform for positioning. Use individual translations
     so the anchor doesn't move when the popup appears. */
  [data-overlay="menu"] {
    @starting-style { translate: var(--menu-offset, 0 -3px); }
  }
  [data-overlay="layer"] > :first-child {
    transition: translate 165ms cubic-bezier(.2,.75,.25,1), scale 165ms cubic-bezier(.2,.75,.25,1);
  }
  [data-overlay="dialog"], [data-overlay="layer"] > :first-child {
    @starting-style { scale: .98; translate: 0 4px; }
  }
  [data-overlay="detail"] {
    /* Keep the floating pane inside its minimum edge gap while it enters.
       An 8px slide overshoots the 10px mobile inset and briefly touches the
       viewport edge during the transition. */
    @starting-style { translate: 4px 0; }
  }

  [data-overlay][data-leaving],
  dialog[data-overlay]:not([open]), dialog[data-overlay]:not([open])::backdrop {
    opacity: 0;
    transition: opacity 100ms ease-in, translate 100ms ease-in, scale 100ms ease-in;
  }
  [data-overlay="dialog"][data-leaving], [data-overlay="layer"][data-leaving] > :first-child {
    scale: .99;
    transition-duration: 100ms;
  }
  [data-overlay="detail"][data-leaving] { translate: 5px 0; }

  /* A native close can flush styles when restoring focus, before Vue's leave
     hook runs. Keep the dialog and its backdrop in the top layer together. */
  @supports (transition-behavior: allow-discrete) {
    dialog[data-overlay]:not([open]), dialog[data-overlay]:not([open])::backdrop {
      transition-property: opacity, translate, scale, display, overlay;
      transition-behavior: allow-discrete;
    }
  }
}
</style>
