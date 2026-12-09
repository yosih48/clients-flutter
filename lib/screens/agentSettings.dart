import 'package:clientsf/l10n/app_localizations.dart';
import 'package:clientsf/widgets/app_widgets.dart';
import 'package:cloud_functions/cloud_functions.dart';
import 'package:flutter/material.dart';
import 'package:font_awesome_flutter/font_awesome_flutter.dart';

import '../componenets/alertDialog.dart';

/// Settings of the WhatsApp agent. The settings live server-side
/// (wahaSessions/{session}); this screen reads and writes them through the
/// getAgentSettings / updateAgentSettings callables, which only ever touch
/// the signed-in owner's own config.
class AgentSettingsPage extends StatefulWidget {
  const AgentSettingsPage({super.key});

  @override
  State<AgentSettingsPage> createState() => _AgentSettingsPageState();
}

/// Stored as the Hebrew word: it goes into the customer's payment message.
const _paymentLabels = ['ביט', 'פייבוקס'];
const _stuckDayOptions = [1, 2, 3, 4, 5, 7, 10, 14];
/// Calls a customer may open via WhatsApp per day (0 = none).
const callLimitOptions = [0, 1, 2, 3, 4, 5, 7, 10, 15, 20, 30, 50];
const _messageLimitOptions = [20, 30, 40, 60, 80, 100, 150, 200, 300, 500];

class _AgentSettingsPageState extends State<AgentSettingsPage> {
  final _functions = FirebaseFunctions.instanceFor(region: 'us-central1');
  final _phoneCtrl = TextEditingController();
  final _businessCtrl = TextEditingController();
  final _linkCtrl = TextEditingController();
  final _extraCtrl = TextEditingController();

  bool _loading = true;
  bool _failed = false;
  bool _connected = false;
  bool _saving = false;

  bool _enabled = true;
  bool _notifyNewCalls = true;
  String _paymentLabel = _paymentLabels.first;
  int _summaryHour = 8;
  int _stuckDays = 3;
  int _maxCalls = 5;
  int _maxMessages = 60;
  String? _phoneError;
  String? _linkError;

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _phoneCtrl.dispose();
    _businessCtrl.dispose();
    _linkCtrl.dispose();
    _extraCtrl.dispose();
    super.dispose();
  }

  void _apply(Map<String, dynamic> d) {
    _connected = d['connected'] == true;
    if (!_connected) return;
    _enabled = d['enabled'] != false;
    _notifyNewCalls = d['notifyNewCalls'] != false;
    _extraCtrl.text = (d['extraInstructions'] ?? '').toString();
    _phoneCtrl.text = (d['ownerPhone'] ?? '').toString();
    _businessCtrl.text = (d['businessName'] ?? '').toString();
    _linkCtrl.text = (d['paymentLink'] ?? '').toString();
    final label = (d['paymentLabel'] ?? '').toString();
    _paymentLabel =
        _paymentLabels.contains(label) ? label : _paymentLabels.first;
    final hour = d['summaryHour'];
    _summaryHour = hour is int && hour >= 0 && hour <= 23 ? hour : 8;
    final days = d['stuckDays'];
    _stuckDays = days is int && days > 0 ? days : 3;
    final calls = d['maxCallsPerDay'];
    _maxCalls = calls is int && calls >= 0 ? calls : 5;
    final msgs = d['maxMessagesPerDay'];
    _maxMessages = msgs is int && msgs > 0 ? msgs : 60;
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _failed = false;
    });
    try {
      final res = await _functions.httpsCallable('getAgentSettings').call();
      _apply(Map<String, dynamic>.from(res.data as Map));
    } catch (e) {
      debugPrint('load agent settings failed: $e');
      _failed = true;
    }
    if (mounted) setState(() => _loading = false);
  }

  bool _validate(AppLocalizations loc) {
    final digits = _phoneCtrl.text.replaceAll(RegExp(r'\D'), '');
    final link = _linkCtrl.text.trim();
    setState(() {
      _phoneError = digits.length < 9 ? loc.agentInvalidPhone : null;
      _linkError = link.isNotEmpty && !RegExp(r'^https://\S+$').hasMatch(link)
          ? loc.agentInvalidLink
          : null;
    });
    return _phoneError == null && _linkError == null;
  }

  Future<void> _save() async {
    final loc = AppLocalizations.of(context)!;
    if (!_validate(loc)) return;
    setState(() => _saving = true);
    try {
      final res = await _functions.httpsCallable('updateAgentSettings').call({
        'enabled': _enabled,
        'ownerPhone': _phoneCtrl.text.trim(),
        'businessName': _businessCtrl.text.trim(),
        'paymentLink': _linkCtrl.text.trim(),
        'paymentLabel': _paymentLabel,
        'summaryHour': _summaryHour,
        'stuckDays': _stuckDays,
        'notifyNewCalls': _notifyNewCalls,
        'maxCallsPerDay': _maxCalls,
        'maxMessagesPerDay': _maxMessages,
        'extraInstructions': _extraCtrl.text.trim(),
      });
      _apply(Map<String, dynamic>.from(res.data as Map));
      showToast(loc.agentSaved);
    } on FirebaseFunctionsException catch (e) {
      debugPrint('save agent settings failed: ${e.code} ${e.message}');
      if (e.message == 'invalid_ownerPhone') {
        setState(() => _phoneError = loc.agentInvalidPhone);
      } else if (e.message == 'invalid_paymentLink') {
        setState(() => _linkError = loc.agentInvalidLink);
      } else {
        showToast(loc.agentSaveFailed);
      }
    } catch (e) {
      debugPrint('save agent settings failed: $e');
      showToast(loc.agentSaveFailed);
    }
    if (mounted) setState(() => _saving = false);
  }

  @override
  Widget build(BuildContext context) {
    final loc = AppLocalizations.of(context)!;
    return Scaffold(
      appBar: AppBar(title: Text(loc.agentSettingsTitle)),
      body: SafeArea(child: _body(loc)),
    );
  }

  Widget _body(AppLocalizations loc) {
    if (_loading) return const LoadingView();
    if (_failed) {
      return EmptyState(
        icon: Icons.cloud_off_rounded,
        title: loc.agentLoadFailed,
        action: OutlinedButton(onPressed: _load, child: Text(loc.retry)),
      );
    }
    if (!_connected) {
      return EmptyState(
        icon: FontAwesomeIcons.whatsapp,
        title: loc.agentNotConnected,
      );
    }

    final theme = Theme.of(context);
    final muted = theme.colorScheme.onSurfaceVariant;
    final hint = TextStyle(color: muted, fontSize: 12.5);

    return ListView(
      padding: const EdgeInsets.fromLTRB(16, 8, 16, 32),
      children: [
        SoftCard(
          padding: const EdgeInsets.symmetric(vertical: 4),
          child: SwitchListTile(
            value: _enabled,
            onChanged: _saving ? null : (v) => setState(() => _enabled = v),
            secondary: const Icon(FontAwesomeIcons.whatsapp,
                color: whatsappGreen),
            title: Text(loc.agentEnabled,
                style: const TextStyle(fontWeight: FontWeight.w600)),
            subtitle: Text(loc.agentEnabledHint, style: hint),
          ),
        ),
        const SizedBox(height: 16),
        SoftCard(
          padding: const EdgeInsets.all(16),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              TextField(
                controller: _phoneCtrl,
                keyboardType: TextInputType.phone,
                textDirection: TextDirection.ltr,
                decoration: InputDecoration(
                  labelText: loc.agentOwnerPhone,
                  errorText: _phoneError,
                  prefixIcon: const Icon(Icons.phone_iphone_rounded),
                ),
                onChanged: (_) {
                  if (_phoneError != null) setState(() => _phoneError = null);
                },
              ),
              const SizedBox(height: 6),
              Text(loc.agentOwnerPhoneHint, style: hint),
              const SizedBox(height: 8),
              SwitchListTile(
                contentPadding: EdgeInsets.zero,
                value: _notifyNewCalls,
                onChanged: (v) => setState(() => _notifyNewCalls = v),
                title: Text(loc.agentNotifyNewCalls,
                    style: const TextStyle(fontWeight: FontWeight.w600)),
                subtitle: Text(loc.agentNotifyNewCallsHint, style: hint),
              ),
              const SizedBox(height: 16),
              TextField(
                controller: _businessCtrl,
                maxLength: 60,
                decoration: InputDecoration(
                  labelText: loc.agentBusinessName,
                  prefixIcon: const Icon(Icons.storefront_rounded),
                  counterText: '',
                ),
              ),
            ],
          ),
        ),
        const SizedBox(height: 24),
        SectionHeader(loc.agentPaymentSection),
        SoftCard(
          padding: const EdgeInsets.all(16),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(loc.agentPaymentLabel,
                  style: const TextStyle(
                      fontWeight: FontWeight.w600, fontSize: 14)),
              const SizedBox(height: 10),
              SizedBox(
                width: double.infinity,
                child: SegmentedButton<String>(
                  showSelectedIcon: false,
                  segments: [
                    ButtonSegment(
                        value: _paymentLabels[0],
                        label: Text(loc.agentPaymentBit)),
                    ButtonSegment(
                        value: _paymentLabels[1],
                        label: Text(loc.agentPaymentPaybox)),
                  ],
                  selected: {_paymentLabel},
                  onSelectionChanged: (s) =>
                      setState(() => _paymentLabel = s.first),
                ),
              ),
              const SizedBox(height: 16),
              TextField(
                controller: _linkCtrl,
                keyboardType: TextInputType.url,
                textDirection: TextDirection.ltr,
                decoration: InputDecoration(
                  labelText: loc.agentPaymentLink,
                  hintText: 'https://',
                  errorText: _linkError,
                  prefixIcon: const Icon(Icons.link_rounded),
                ),
                onChanged: (_) {
                  if (_linkError != null) setState(() => _linkError = null);
                },
              ),
              const SizedBox(height: 6),
              Text(loc.agentPaymentLinkHint, style: hint),
            ],
          ),
        ),
        const SizedBox(height: 24),
        SectionHeader(loc.agentRemindersSection),
        SoftCard(
          padding: const EdgeInsets.all(16),
          child: Column(
            children: [
              DropdownButtonFormField<int>(
                value: _summaryHour,
                decoration: InputDecoration(
                  labelText: loc.agentSummaryHour,
                  prefixIcon: const Icon(Icons.wb_sunny_outlined),
                ),
                items: [
                  for (var h = 0; h < 24; h++)
                    DropdownMenuItem(
                      value: h,
                      child: Text('${h.toString().padLeft(2, '0')}:00',
                          textDirection: TextDirection.ltr),
                    ),
                ],
                onChanged: (v) => setState(() => _summaryHour = v ?? 8),
              ),
              const SizedBox(height: 16),
              DropdownButtonFormField<int>(
                value: _stuckDays,
                decoration: InputDecoration(
                  labelText: loc.agentStuckDays,
                  prefixIcon: const Icon(Icons.hourglass_bottom_rounded),
                ),
                items: [
                  for (final d in {..._stuckDayOptions, _stuckDays}.toList()
                    ..sort())
                    DropdownMenuItem(value: d, child: Text(loc.agentDays(d))),
                ],
                onChanged: (v) => setState(() => _stuckDays = v ?? 3),
              ),
            ],
          ),
        ),
        const SizedBox(height: 24),
        SectionHeader(loc.agentLimitsSection),
        SoftCard(
          padding: const EdgeInsets.all(16),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              DropdownButtonFormField<int>(
                value: _maxCalls,
                decoration: InputDecoration(
                  labelText: loc.agentMaxCalls,
                  prefixIcon: const Icon(Icons.confirmation_number_outlined),
                ),
                items: [
                  for (final n in {...callLimitOptions, _maxCalls}.toList()
                    ..sort())
                    DropdownMenuItem(
                        value: n, child: Text(callLimitLabel(loc, n))),
                ],
                onChanged: (v) => setState(() => _maxCalls = v ?? 5),
              ),
              const SizedBox(height: 16),
              DropdownButtonFormField<int>(
                value: _maxMessages,
                decoration: InputDecoration(
                  labelText: loc.agentMaxMessages,
                  prefixIcon: const Icon(Icons.chat_bubble_outline_rounded),
                ),
                items: [
                  for (final n in {..._messageLimitOptions, _maxMessages}
                      .toList()
                    ..sort())
                    DropdownMenuItem(value: n, child: Text('$n')),
                ],
                onChanged: (v) => setState(() => _maxMessages = v ?? 60),
              ),
              const SizedBox(height: 8),
              Text(loc.agentLimitsHint, style: hint),
            ],
          ),
        ),
        const SizedBox(height: 24),
        SectionHeader(loc.agentInstructionsSection),
        SoftCard(
          padding: const EdgeInsets.all(16),
          child: TextField(
            controller: _extraCtrl,
            minLines: 3,
            maxLines: 8,
            maxLength: 500,
            decoration: InputDecoration(
              labelText: loc.agentExtraInstructions,
              hintText: loc.agentExtraInstructionsHint,
              alignLabelWithHint: true,
            ),
          ),
        ),
        const SizedBox(height: 28),
        SizedBox(
          height: 52,
          child: ElevatedButton(
            onPressed: _saving ? null : _save,
            child: _saving
                ? const SizedBox(
                    width: 22,
                    height: 22,
                    child: CircularProgressIndicator(strokeWidth: 2.5))
                : Text(loc.save),
          ),
        ),
      ],
    );
  }
}

/// "No calls" for 0, else the number.
String callLimitLabel(AppLocalizations loc, int n) =>
    n == 0 ? loc.agentNoCalls : '$n';
