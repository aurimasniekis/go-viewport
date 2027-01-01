<script setup lang="ts">
// After the Shot component of the sibling projects' sites (Apache-2.0, same author).
import { computed } from 'vue'
import { withBase } from 'vitepress'

// A picture of the real interface from public/screenshots (`make screenshots`). Each
// has a light and a dark version, and the one of the site's theme is shown.
const props = defineProps<{ name: string; alt: string; caption?: string }>()
const phone = computed(() => props.name.startsWith('phone-'))
</script>

<template>
  <figure class="shot" :class="{ 'shot-phone': phone }">
    <img
      v-for="theme in ['light', 'dark']"
      :key="theme"
      :class="`shot-${theme}`"
      :src="withBase(`/screenshots/${name}-${theme}.png`)"
      :alt="alt"
      loading="lazy"
      :width="phone ? 780 : 1440"
      :height="phone ? 1688 : 900"
    />
    <figcaption v-if="caption">{{ caption }}</figcaption>
  </figure>
</template>
