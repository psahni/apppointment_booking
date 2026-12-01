-- Consolidate channel-specific outboxes into one durable notification record.
ALTER TABLE whatsapp_attempts DROP CONSTRAINT whatsapp_attempts_notification_id_whatsapp_notifications_id_fk;
DROP TABLE whatsapp_attempts;
DROP TABLE email_attempts;

ALTER TABLE whatsapp_notifications RENAME TO notifications;
ALTER TABLE notifications ADD COLUMN channel text NOT NULL DEFAULT 'whatsapp';
ALTER TABLE notifications ADD COLUMN started_at timestamptz;
ALTER TABLE notifications ADD COLUMN sent_at timestamptz;
ALTER TABLE notifications ADD COLUMN provider_reference text;
UPDATE notifications SET provider_reference = api_message_id,
	started_at = CASE WHEN status IN ('sending', 'accepted', 'failed', 'uncertain') THEN updated_at ELSE NULL END,
	sent_at = CASE WHEN status = 'accepted' THEN updated_at ELSE NULL END;
ALTER TABLE notifications DROP COLUMN api_message_id;
ALTER TABLE notifications DROP CONSTRAINT whatsapp_appointment_event;
ALTER TABLE notifications DROP CONSTRAINT whatsapp_event;
ALTER TABLE notifications DROP CONSTRAINT whatsapp_status;
ALTER TABLE notifications DROP CONSTRAINT whatsapp_attempt_count;

INSERT INTO notifications (id, channel, appointment_id, event, status, attempts, started_at, sent_at, available_at, updated_at, same_day_slots, provider_reference, error_code)
SELECT id, 'email', appointment_id, event, status, attempts,
	CASE WHEN status IN ('sending', 'accepted', 'failed', 'uncertain') THEN updated_at ELSE NULL END,
	CASE WHEN status = 'accepted' THEN updated_at ELSE NULL END,
	available_at, updated_at, same_day_slots, provider_message_id, error_code
FROM email_notifications;
DROP TABLE email_notifications;

ALTER TABLE notifications ADD CONSTRAINT notification_appointment_event_channel UNIQUE (appointment_id, event, channel);
ALTER TABLE notifications ADD CONSTRAINT notification_channel CHECK (channel IN ('email', 'whatsapp'));
ALTER TABLE notifications ADD CONSTRAINT notification_event CHECK (event IN ('booking_created', 'appointment_cancelled'));
ALTER TABLE notifications ADD CONSTRAINT notification_status CHECK (status IN ('pending', 'sending', 'accepted', 'failed', 'uncertain', 'suppressed'));
ALTER TABLE notifications ADD CONSTRAINT notification_attempt_count CHECK (attempts BETWEEN 0 AND 1000);
CREATE INDEX notifications_dispatch_idx ON notifications (channel, status, available_at);
