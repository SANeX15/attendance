export class ApiError extends Error {
  constructor(status, message, data = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.data = data;
  }
}

async function request(path, options = {}) {
  const { body, headers, ...rest } = options;
  const init = {
    credentials: 'include',
    ...rest,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  };

  let res;
  try {
    res = await fetch(path, init);
  } catch {
    throw new ApiError(0, 'Network error. Check your connection.');
  }

  const contentType = res.headers.get('content-type') || '';
  const isJson = contentType.includes('application/json');
  const data = isJson ? await res.json().catch(() => null) : await res.text().catch(() => '');

  if (!res.ok) {
    const message =
      (data && typeof data === 'object' && data.error) ||
      (typeof data === 'string' && data) ||
      `Request failed (${res.status})`;
    throw new ApiError(res.status, message, data);
  }

  return data;
}

export const api = {
  // Auth
  login: (email, password) => request('/api/auth/login', { method: 'POST', body: { email, password } }),
  logout: () => request('/api/auth/logout', { method: 'POST' }),
  me: () => request('/api/auth/me'),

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

  // Rooms (admin)
  listRooms: () => request('/api/rooms'),
  createRoom: (room) => request('/api/rooms', { method: 'POST', body: room }),
  updateRoom: (roomId, patch) =>
    request(`/api/rooms/${encodeURIComponent(roomId)}`, { method: 'PATCH', body: patch }),
};
