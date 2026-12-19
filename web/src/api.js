import { getDeviceId } from './device.js';

export class ApiError extends Error {
  constructor(status, message, data = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.data = data;
  }
}

export const DEVICE_MISMATCH_MSG =
  'This account is linked to another phone. Ask your teacher or admin to reset it.';

const SERVER_UNREACHABLE_MSG = "Can't reach the server. Check your connection and try again.";

let onDeviceMismatchHandler = null;
export function setOnDeviceMismatch(fn) {
  onDeviceMismatchHandler = fn;
}

async function request(path, options = {}) {
  const { body, headers, ...rest } = options;
  const deviceId = await getDeviceId();
  const init = {
    credentials: 'include',
    ...rest,
    headers: {
      'X-Device-Id': deviceId,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  };

  let res;
  try {
    res = await fetch(path, init);
  } catch {
    throw new ApiError(0, SERVER_UNREACHABLE_MSG);
  }

  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  const isJson = contentType.includes('application/json');

  if (!isJson) {
    const msg = res.status >= 500 ? 'Server error, try again' : `Request failed (${res.status})`;
    throw new ApiError(res.status, msg);
  }

  const data = await res.json().catch(() => null);

  if (!res.ok) {
    if (res.status >= 500) {
      throw new ApiError(res.status, 'Server error, try again', data);
    }
    const rawError =
      data && typeof data === 'object' && typeof data.error === 'string' && data.error
        ? data.error
        : null;
    if (res.status === 403 && rawError === 'device_mismatch') {
      if (onDeviceMismatchHandler) {
        onDeviceMismatchHandler();
      }
      throw new ApiError(res.status, DEVICE_MISMATCH_MSG, data);
    }
    const rawMessage = rawError || `Request failed (${res.status})`;
    throw new ApiError(res.status, rawMessage.slice(0, 200), data);
  }

  return data;
}

export const api = {
  // Auth
  login: (email, password) => request('/api/auth/login', { method: 'POST', body: { email, password } }),
  logout: () => request('/api/auth/logout', { method: 'POST' }),
  me: () => request('/api/auth/me'),
  changePassword: (current, nextPassword) =>
    request('/api/auth/change-password', { method: 'POST', body: { current, new: nextPassword } }),

  // Attendance
  scanQr: (classId, payload) =>
    request('/api/attendance/scan', { method: 'POST', body: { classId, payload } }),
  submitLocation: (attemptId, coords) =>
    request(`/api/attendance/${encodeURIComponent(attemptId)}/location`, {
      method: 'POST',
      body: coords,
    }),
  getHistory: () => request('/api/attendance/history'),

  // Classes
  listClasses: () => request('/api/classes'),
  createClass: (name, roomId) => request('/api/classes', { method: 'POST', body: { name, roomId } }),
  getClassDeletePreview: (classId) => request(`/api/classes/${classId}/delete-preview`),
  deleteClass: (classId) => request(`/api/classes/${classId}`, { method: 'DELETE' }),
  listEnrollments: (classId) => request(`/api/classes/${classId}/enrollments`),
  enrollStudent: (classId, email) =>
    request(`/api/classes/${classId}/enrollments`, { method: 'POST', body: { email } }),
  removeEnrollment: (classId, userId) =>
    request(`/api/classes/${classId}/enrollments/${userId}`, { method: 'DELETE' }),
  getClassAttendance: (classId, session) => {
    const qs = session ? `?session=${encodeURIComponent(session)}` : '';
    return request(`/api/classes/${classId}/attendance${qs}`);
  },
  getClassExportUrl: (classId, session) => {
    const qs = session ? `?session=${encodeURIComponent(session)}` : '';
    return `/api/classes/${classId}/attendance/export${qs}`;
  },
  getClassReport: (classId, session) => {
    const qs = session ? `?session=${encodeURIComponent(session)}` : '';
    return request(`/api/classes/${classId}/report${qs}`);
  },
  getClassReportExportUrl: (classId, session) => {
    const qs = session ? `?session=${encodeURIComponent(session)}` : '';
    return `/api/classes/${classId}/report/export${qs}`;
  },
  getClassSummary: (classId) => request(`/api/classes/${classId}/summary`),
  getClassSummaryExportUrl: (classId) => `/api/classes/${classId}/summary/export`,

  // Users (admin)
  listUsers: (role) => {
    const qs = role ? `?role=${encodeURIComponent(role)}` : '';
    return request(`/api/users${qs}`);
  },
  createUser: (payload) => request('/api/users', { method: 'POST', body: payload }),
  importUsers: (csv) => request('/api/users/import', { method: 'POST', body: { csv } }),
  resetUserPassword: (userId) =>
    request(`/api/users/${userId}/reset-password`, { method: 'POST' }),
  resetUserDevice: (userId) =>
    request(`/api/users/${userId}/reset-device`, { method: 'POST' }),
  deleteUser: (userId) => request(`/api/users/${userId}`, { method: 'DELETE' }),

  // Rooms (admin)
  listRooms: () => request('/api/rooms'),
  createRoom: (room) => request('/api/rooms', { method: 'POST', body: room }),
  updateRoom: (roomId, patch) =>
    request(`/api/rooms/${encodeURIComponent(roomId)}`, { method: 'PATCH', body: patch }),
};
