import { CheckCircle2, MessageSquareText, XCircle } from 'lucide-react';
import { FormDialog } from '../FormDialog';
import './capabilities.css';

export type ApprovalResult = {
  employeeName?: string;
  decisions: { name: string; action: string }[];
};

const outcomes = [
  { action: 'APPROVE', label: 'Approved', Icon: CheckCircle2 },
  { action: 'REQUEST_CHANGES', label: 'Changes requested', Icon: MessageSquareText },
  { action: 'REJECT', label: 'Rejected', Icon: XCircle },
];

export function ApprovalConfirmation({
  result,
  onClose,
}: {
  result: ApprovalResult;
  onClose: () => void;
}) {
  return (
    <FormDialog
      title="Approval decision confirmed"
      className="cap-approval-confirmation"
      onClose={onClose}
      footer={
        <button type="button" className="admin-primary" onClick={onClose}>
          Done
        </button>
      }
    >
      <div className="cap-confirmation-heading">
        <CheckCircle2 size={28} aria-hidden="true" />
        <div>
          <strong>{result.employeeName || 'Review completed'}</strong>
          <p>Your decisions have been saved.</p>
        </div>
      </div>
      {outcomes.map(({ action, label, Icon }) => {
        const items = result.decisions.filter(item => item.action === action);
        if (!items.length) return null;
        return (
          <section key={action} className="cap-confirmation-group" data-outcome={action}>
            <h3>
              <Icon size={17} aria-hidden="true" /> {label} ({items.length})
            </h3>
            <ul>
              {items.map((item, index) => (
                <li key={index}>{item.name}</li>
              ))}
            </ul>
          </section>
        );
      })}
    </FormDialog>
  );
}
