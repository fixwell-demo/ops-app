import type { Database } from '@/lib/database.types';

// Human labels for the enum values of the database, in one place.
type Enums = Database['public']['Enums'];

export const SERVICE_TYPE_LABELS: Record<Enums['service_type'], string> = {
  plumbing: 'Plumbing',
  electrical: 'Electrical',
  cleaning: 'Cleaning',
  appliance_repair: 'Appliance repair',
  other: 'Other',
};

export const INQUIRY_SOURCE_LABELS: Record<Enums['inquiry_source'], string> = {
  form: 'Web form',
  email: 'Email',
  voice: 'Voice',
  phone: 'Phone',
};

export const INQUIRY_STATUS_LABELS: Record<Enums['inquiry_status'], string> = {
  new: 'New',
  in_review: 'In review',
  converted: 'Converted',
  closed: 'Closed',
};

export const JOB_STATUS_LABELS: Record<Enums['job_status'], string> = {
  scheduled: 'Scheduled',
  assigned: 'Assigned',
  in_progress: 'In progress',
  done: 'Done',
  cancelled: 'Cancelled',
};

export const DRAFT_STATUS_LABELS: Record<Enums['draft_status'], string> = {
  pending: 'Pending',
  approved: 'Approved',
  rejected: 'Rejected',
};

export const DRAFT_ORIGIN_LABELS: Record<Enums['draft_origin'], string> = {
  fixture: 'Sample draft',
  ai_desk: 'Drafted automatically',
};
