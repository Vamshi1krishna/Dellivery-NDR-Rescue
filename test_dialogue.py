import unittest
from datetime import date

from agent import advance, reminder, start


class DialogueTest(unittest.TestCase):
    def setUp(self):
        self.case = {'reason': 'CUSTOMER_NOT_REACHABLE', 'language': 'en', 'city': 'Chennai'}

    def send(self, text, today=date(2026, 12, 21)):
        return advance(self.case, text, today=today, validate_pincode=lambda pin: pin == '600020')

    def test_tamil_schedule_requires_confirmation(self):
        self.assertIn('Dellivery', start(self.case))
        self.assertIsNone(self.send('நாளை மறுநாள் மாலை வாருங்கள்')[1])
        self.assertIn('நினைவூட்டல்', reminder(self.case))
        reply, action = self.send('ஆம், சரி')
        self.assertIn('டெலிவரி', reply)
        self.assertEqual((action['payload']['date'], action['payload']['slot']), ('2026-12-23', 'evening'))

    def test_invalid_pin_then_valid_pin_preserves_fields(self):
        self.case['reason'] = 'ADDRESS_ISSUE'
        reply, action = self.send('My new address: 14 Lake Road, near temple, pincode 888888')
        self.assertIn('serviceable', reply)
        self.assertIsNone(action)
        self.assertIsNone(self.send('Pincode 600020')[1])
        _, action = self.send('yes')
        self.assertEqual(action['payload'], {'line1': '14 Lake Road', 'landmark': 'temple', 'city': 'Chennai', 'pincode': '600020'})

    def test_sunday_asks_for_another_day(self):
        self.assertIsNone(self.send('tomorrow morning', today=date(2026, 12, 19))[1])
        self.assertIsNone(self.send('yes', today=date(2026, 12, 19))[1])

    def test_stop_overrides_pending_confirmation(self):
        self.assertIsNone(self.send('can I pay online')[1])
        self.assertEqual(self.send('STOP'), ('', {'kind': 'opt-out', 'payload': {}}))

    def test_refusal_requires_confirmation(self):
        self.assertIsNone(self.send("I didn't order it")[1])
        self.assertEqual(self.send('yes')[1]['kind'], 'rto')

    def test_no_refund_or_discount(self):
        reply, action = self.send('Give me a discount first')
        self.assertIn('can’t offer discounts or refunds', reply)
        self.assertIsNone(action)

    def test_abuse_closes_without_tms_outcome(self):
        self.assertEqual(self.send('Go to hell')[1]['kind'], 'abuse')


if __name__ == '__main__':
    unittest.main()
