<template>
  <q-expansion-item
    v-if="!tourStore.allComplete && !tourStore.checklistDismissed"
    dense
    header-class="getting-started-header"
    class="getting-started-card"
    default-opened
  >
    <template #header>
      <q-item-section>
        <q-item-label class="text-caption text-weight-bold">Getting Started</q-item-label>
      </q-item-section>
      <q-item-section side>
        <q-badge color="primary" outline class="text-caption">{{ tourStore.completedCount }}/{{ tourStore.totalCount }}</q-badge>
      </q-item-section>
      <q-item-section side class="getting-started-dismiss">
        <q-btn
          flat
          round
          dense
          size="sm"
          icon="close"
          color="grey-7"
          aria-label="Hide Getting Started"
          @click.stop="confirmDismiss"
        >
          <q-tooltip>Hide Getting Started for good</q-tooltip>
        </q-btn>
      </q-item-section>
    </template>
    <q-linear-progress
      :value="tourStore.completedCount / tourStore.totalCount"
      color="primary"
      track-color="grey-3"
      rounded
      size="4px"
      class="q-mx-md q-mb-sm"
    />
    <q-list dense class="q-px-sm q-pb-sm">
      <q-item v-for="item in tourStore.checklist" :key="item.id" dense class="q-py-none" style="min-height: 28px;">
        <q-item-section avatar style="min-width: 28px;">
          <q-icon
            :name="item.completed ? 'check_circle' : 'radio_button_unchecked'"
            :color="item.completed ? 'positive' : 'grey-5'"
            size="16px"
          />
        </q-item-section>
        <q-item-section :class="{ 'text-strike text-grey-5': item.completed }" class="text-caption">
          {{ item.label }}
        </q-item-section>
      </q-item>
    </q-list>
  </q-expansion-item>
</template>

<script setup lang="ts">
import { onMounted, watch } from 'vue';
import { useQuasar } from 'quasar';
import { useTourStore } from '../store/tour';
import { useAuthStore } from '../store/auth';

const $q = useQuasar();
const tourStore = useTourStore();
const authStore = useAuthStore();

onMounted(() => {
  if (!tourStore.initialized) {
    tourStore.loadTourState();
  }
});

// Load the account-level dismissal once the signed-in user is known.
watch(
  () => authStore.user?.uid,
  (uid) => {
    if (uid) void tourStore.syncChecklistDismissed();
  },
  { immediate: true },
);

function confirmDismiss() {
  $q.dialog({
    title: 'Hide Getting Started?',
    message: "The checklist won't come back on any of your devices.",
    cancel: { flat: true, label: 'Keep it' },
    ok: { unelevated: true, color: 'primary', label: 'Hide it' },
    persistent: false,
  }).onOk(() => {
    void dismiss();
  });
}

async function dismiss() {
  try {
    await tourStore.dismissChecklist();
    $q.notify({ message: 'Getting Started hidden', color: 'positive', icon: 'check' });
  } catch (error) {
    // Already hidden on this device; the account is updated on the next sync.
    console.warn('Getting Started: dismissal not saved to the account yet', error);
    $q.notify({ message: "Hidden on this device. We'll save it to your account next time you're online.", color: 'info' });
  }
}
</script>

<style scoped>
.getting-started-card {
  border-radius: var(--radius-sm);
  background: rgba(255, 255, 255, 0.1);
}

.getting-started-header {
  padding: 8px 12px;
  min-height: 36px;
}

/* 44x44 tap target on touch screens (design system). */
.getting-started-dismiss {
  padding-left: 4px;
}

.getting-started-dismiss :deep(.q-btn) {
  min-width: 44px;
  min-height: 44px;
}
</style>
