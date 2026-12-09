import 'dart:async';

import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:cloud_functions/cloud_functions.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';

import '../objects/clients.dart';
import '../screens/clientCalls.dart';
import '../screens/clientInfo.dart';
import 'alertDialog.dart';

/// Push notifications for new calls and new clients that come from WhatsApp.
///
/// The server sends them only for WhatsApp calls (calls opened in the app send
/// nothing). This registers the device's token for the signed-in owner, shows
/// a toast while the app is open, and opens the client's calls on tap.
class PushService {
  PushService._();

  static final navigatorKey = GlobalKey<NavigatorState>();
  static final _functions = FirebaseFunctions.instanceFor(region: 'us-central1');
  static final List<StreamSubscription> _subs = [];
  static String? _uid;

  static bool get _supported =>
      !kIsWeb &&
      (defaultTargetPlatform == TargetPlatform.android ||
          defaultTargetPlatform == TargetPlatform.iOS);

  /// Call when an owner is signed in. Safe to call again for the same user.
  static Future<void> start() async {
    final user = FirebaseAuth.instance.currentUser;
    if (!_supported || user == null || _uid == user.uid) return;
    _uid = user.uid;
    try {
      final messaging = FirebaseMessaging.instance;
      final perm = await messaging.requestPermission();
      if (perm.authorizationStatus == AuthorizationStatus.denied) return;

      final token = await messaging.getToken();
      if (token != null) await _register(token);
      _subs
        ..add(messaging.onTokenRefresh.listen(_register))
        ..add(FirebaseMessaging.onMessage.listen(_onForeground))
        ..add(FirebaseMessaging.onMessageOpenedApp.listen(_openFromPush));
      final initial = await messaging.getInitialMessage();
      if (initial != null) _openFromPush(initial);
    } catch (e) {
      debugPrint('push setup failed: $e');
    }
  }

  /// Call before signing out (needs the user still signed in).
  static Future<void> stop() async {
    if (!_supported || _uid == null) return;
    _uid = null;
    for (final s in _subs) {
      await s.cancel();
    }
    _subs.clear();
    try {
      final token = await FirebaseMessaging.instance.getToken();
      if (token != null) {
        await _functions
            .httpsCallable('unregisterPushToken')
            .call({'token': token});
      }
      await FirebaseMessaging.instance.deleteToken();
    } catch (e) {
      debugPrint('push unregister failed: $e');
    }
  }

  static Future<void> _register(String token) async {
    try {
      await _functions.httpsCallable('registerPushToken').call({
        'token': token,
        'platform': defaultTargetPlatform.name,
      });
    } catch (e) {
      debugPrint('push register failed: $e');
    }
  }

  static void _onForeground(RemoteMessage m) {
    final n = m.notification;
    if (n == null) return;
    showToast([n.title, n.body].whereType<String>().join('\n'));
  }

  static Future<void> _openFromPush(RemoteMessage m) async {
    final clientId = m.data['clientId'];
    final uid = FirebaseAuth.instance.currentUser?.uid;
    final type = m.data['type'];
    if ((type != 'new_call' && type != 'new_client') ||
        clientId == null ||
        uid == null) {
      return;
    }
    try {
      final doc = await FirebaseFirestore.instance
          .collection('users')
          .doc(uid)
          .collection('user_data')
          .doc(clientId)
          .get();
      final data = doc.data();
      if (data == null) return;
      final client = Todo(
        id: doc.id,
        name: data['name'] as String?,
        email: data['email'] as String?,
        address: data['address'] as String?,
        phone: data['phone']?.toString(),
        completed: false,
        source: data['source'] as String?,
      );
      // A new call opens the client's calls; a new client, their details.
      navigatorKey.currentState?.push(MaterialPageRoute(
        builder: (_) => type == 'new_client'
            ? clientInfo(user: client)
            : CallsScreen(clientId: client),
      ));
    } catch (e) {
      debugPrint('open from push failed: $e');
    }
  }
}
