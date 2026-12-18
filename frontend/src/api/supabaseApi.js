import { supabase } from '../lib/supabaseClient';
import { useAuthStore } from '../store/authStore';
import { signOutCurrentSession } from '../../../shared/authSession.mjs';
import { createAuthApiOperations } from '../../../shared/authApiOperations.mjs';
import { deleteR2Images, uploadImageToR2 } from '../../../shared/r2Media.js';
import {
  getCurrentUserProfile,
  ProfileResolutionError,
  requireResolvedProfile,
} from './profileResolution.mjs';
import { getStoragePublicUrl } from './storageUrls.mjs';

const USER_PROFILE_COLUMNS =
  'id,email,username,steam_id,profile_picture,role,banned,ban_reason,banned_at,created_at';
const USER_ADMIN_COLUMNS =
  'id,email,username,role,created_at,banned,ban_reason,banned_at';
const USER_BAN_COLUMNS = 'id,username,banned,ban_reason,banned_at';

const sanitizeStorageFileName = (fileName) => {
  const safeName = (fileName || 'file')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'file';

  const extension = fileName.includes('.') ? fileName.slice(fileName.lastIndexOf('.')) : '';
  const truncatedBase = safeName.length > 80 ? safeName.slice(0, 80) : safeName;

  return `${truncatedBase}${extension}`.toLowerCase();
};

const uploadLineImage = async (file) => {
  if (!file) return null;
  if (file.type && !file.type.startsWith('image/')) {
    throw new Error('Line zoom images must be image files');
  }

  const { url } = await uploadImageToR2(supabase, file, 'line');
  return url;
};

// Auth API
export const authAPI = {
  ...createAuthApiOperations(supabase),
  logout: async () => {
    await signOutCurrentSession(supabase.auth);
  },
};

// Maps API
export const mapsAPI = {
  getAll: async () => {
    try {
      const { data, error } = await supabase.from('maps').select('*');
      if (error) throw error;
      return { data };
    } catch (error) {
      throw new Error(error.message || 'Failed to fetch maps');
    }
  },

  getById: async (mapId) => {
    try {
      const { data: mapData, error: mapError } = await supabase
        .from('maps')
        .select('*')
        .eq('id', mapId)
        .single();

      if (mapError) throw mapError;

      const { data: pointsData, error: pointsError } = await supabase
        .from('utility_points')
        .select('*')
        .eq('map_id', mapId);

      if (pointsError) throw pointsError;

      return {
        data: {
          ...mapData,
          utility_points: pointsData,
        },
      };
    } catch (error) {
      throw new Error(error.message || 'Failed to fetch map');
    }
  },

  create: async (formData) => {
    const uploadedR2Images = [];
    try {
      // Handle image upload if exists
      let imageUrl = null;
      if (formData.get('file')) {
        const file = formData.get('file');
        ({ url: imageUrl } = await uploadImageToR2(supabase, file, 'map'));
        uploadedR2Images.push(imageUrl);
      }

      const { data, error } = await supabase
        .from('maps')
        .insert([
          {
            name: formData.get('name'),
            image_url: imageUrl,
          },
        ])
        .select();

      if (error) throw error;
      return { data: data[0] };
    } catch (error) {
      await deleteR2Images(supabase, uploadedR2Images);
      throw new Error(error.message || 'Failed to create map');
    }
  },
};

// Utility Points API
export const utilityPointsAPI = {
  getByMapId: async (mapId) => {
    try {
      const { data, error } = await supabase
        .from('utility_points')
        .select('*')
        .eq('map_id', mapId);

      if (error) throw error;
      return { data };
    } catch (error) {
      throw new Error(error.message || 'Failed to fetch utility points');
    }
  },

  getByMapIds: async (mapIds) => {
    if (!mapIds.length) return { data: [] };

    try {
      const pageSize = 1000;
      const points = [];

      for (let from = 0; ; from += pageSize) {
        const { data, error } = await supabase
          .from('utility_points')
          .select('*')
          .in('map_id', mapIds)
          .order('map_id')
          .order('id')
          .range(from, from + pageSize - 1);

        if (error) throw error;
        points.push(...(data || []));
        if (!data || data.length < pageSize) break;
      }

      return { data: points };
    } catch (error) {
      throw new Error(error.message || 'Failed to fetch utility points');
    }
  },

  create: async (mapId, formData) => {
    const uploadedR2Images = [];
    try {
      let mediaUrl = null;
      let imageUrl = null;
      let videoUrl = null;
      
      const externalVideoUrl = formData.get('video_url')?.trim() || null;
      if (formData.get('file')) {
        const file = formData.get('file');
        if (file.type.startsWith('image/')) {
          ({ url: imageUrl } = await uploadImageToR2(supabase, file, 'utility', mapId));
          uploadedR2Images.push(imageUrl);
        } else if (file.type.startsWith('video/')) {
          const safeFileName = sanitizeStorageFileName(file.name || 'file');
          const { data: uploadData, error: uploadError } = await supabase.storage
            .from('utility-points')
            .upload(`${mapId}/${Date.now()}-${safeFileName}`, file);

          if (uploadError) throw uploadError;
          mediaUrl = uploadData.path;
          videoUrl = mediaUrl;
        } else {
          throw new Error('Only image and video files are supported');
        }
      }

      const insertData = {
        map_id: mapId,
        name: formData.get('name'),
        utility_type: formData.get('utility_type'),
        x: parseFloat(formData.get('x')),
        y: parseFloat(formData.get('y')),
        description: formData.get('description'),
        suggested_by: formData.get('suggested_by')?.trim() || null,
        image_url: imageUrl,
        video_url: videoUrl || externalVideoUrl,
      };
      if (formData.get('utility_type') === 'line') {
        insertData.zoom_in_image_url = await uploadLineImage(formData.get('zoom_in_file'));
        insertData.zoom_out_image_url = await uploadLineImage(formData.get('zoom_out_file'));
        uploadedR2Images.push(insertData.zoom_in_image_url, insertData.zoom_out_image_url);
      }
      const teamValue = formData.get('team');
      if (teamValue) insertData.team = teamValue;

      let response = await supabase
        .from('utility_points')
        .insert([insertData], { returning: 'minimal' });

      if (response.error && teamValue) {
        delete insertData.team;
        response = await supabase
          .from('utility_points')
          .insert([insertData], { returning: 'minimal' });
      }

      if (response.error) throw response.error;
      return { data: null };
    } catch (error) {
      await deleteR2Images(supabase, uploadedR2Images);
      throw new Error(error.message || 'Failed to create utility point');
    }
  },

  update: async (pointId, formData) => {
    const uploadedR2Images = [];
    try {
      const { data: previousPoint, error: previousPointError } = await supabase
        .from('utility_points')
        .select('map_id,image_url,zoom_in_image_url,zoom_out_image_url')
        .eq('id', pointId)
        .single();
      if (previousPointError) throw previousPointError;

      const externalVideoUrl = formData.get('video_url')?.trim() || null;
      let mediaUrl = null;
      let uploadedFileType = null;
      if (formData.get('file')) {
        const file = formData.get('file');
        uploadedFileType = file.type;
        if (file.type.startsWith('image/')) {
          ({ url: mediaUrl } = await uploadImageToR2(supabase, file, 'utility', previousPoint.map_id));
          uploadedR2Images.push(mediaUrl);
        } else if (file.type.startsWith('video/')) {
          const safeFileName = sanitizeStorageFileName(file.name || 'file');
          const { data: uploadData, error: uploadError } = await supabase.storage
            .from('utility-points')
            .upload(`${previousPoint.map_id}/${Date.now()}-${safeFileName}`, file);

          if (uploadError) throw uploadError;
          mediaUrl = uploadData.path;
        } else {
          throw new Error('Only image and video files are supported');
        }
      }

      const updateData = {
        name: formData.get('name'),
        utility_type: formData.get('utility_type'),
        x: parseFloat(formData.get('x')),
        y: parseFloat(formData.get('y')),
        description: formData.get('description'),
      };
      if (formData.has('suggested_by')) {
        updateData.suggested_by = formData.get('suggested_by').trim() || null;
      }
      if (formData.get('utility_type') === 'line') {
        const zoomInImageUrl = await uploadLineImage(formData.get('zoom_in_file'));
        const zoomOutImageUrl = await uploadLineImage(formData.get('zoom_out_file'));
        uploadedR2Images.push(zoomInImageUrl, zoomOutImageUrl);
        if (zoomInImageUrl) updateData.zoom_in_image_url = zoomInImageUrl;
        if (zoomOutImageUrl) updateData.zoom_out_image_url = zoomOutImageUrl;
      }
      const teamValue = formData.get('team');
      if (teamValue) updateData.team = teamValue;

      if (externalVideoUrl) {
        updateData.video_url = externalVideoUrl;
        updateData.image_url = null;
      }

      if (mediaUrl) {
        if (uploadedFileType && uploadedFileType.startsWith('video/')) {
          updateData.video_url = mediaUrl;
          updateData.image_url = null;
        } else {
          updateData.image_url = mediaUrl;
          updateData.video_url = null;
        }
      }

      let response = await supabase
        .from('utility_points')
        .update(updateData, { returning: 'minimal' })
        .eq('id', pointId);

      if (response.error && teamValue) {
        delete updateData.team;
        response = await supabase
          .from('utility_points')
          .update(updateData, { returning: 'minimal' })
          .eq('id', pointId);
      }

      if (response.error) throw response.error;
      const obsoleteImageUrls = [
        ['image_url', previousPoint.image_url],
        ['zoom_in_image_url', previousPoint.zoom_in_image_url],
        ['zoom_out_image_url', previousPoint.zoom_out_image_url],
      ]
        .filter(([field, oldUrl]) => (
          oldUrl && Object.prototype.hasOwnProperty.call(updateData, field) && updateData[field] !== oldUrl
        ))
        .map(([, oldUrl]) => oldUrl);
      const r2Cleanup = await deleteR2Images(supabase, obsoleteImageUrls);
      return { data: null, r2Cleanup };
    } catch (error) {
      await deleteR2Images(supabase, uploadedR2Images);
      throw new Error(error.message || 'Failed to update utility point');
    }
  },

  delete: async (pointId) => {
    try {
      const { data: point, error: pointError } = await supabase
        .from('utility_points')
        .select('image_url,zoom_in_image_url,zoom_out_image_url')
        .eq('id', pointId)
        .maybeSingle();
      if (pointError) throw pointError;

      const { error } = await supabase
        .from('utility_points')
        .delete()
        .eq('id', pointId);

      if (error) throw error;
      const r2Cleanup = await deleteR2Images(supabase, [
        point?.image_url,
        point?.zoom_in_image_url,
        point?.zoom_out_image_url,
      ]);
      return { success: true, r2Cleanup };
    } catch (error) {
      throw new Error(error.message || 'Failed to delete utility point');
    }
  },
};

// Suggestions API
export const suggestionsAPI = {
  getAll: async ({ includeAuthorNames = false } = {}) => {
    try {
      const selection = includeAuthorNames ? '*, users(username)' : '*';
      const { data, error } = await supabase
        .from('suggestions')
        .select(selection)
        .order('created_at', { ascending: false });

      if (error) throw error;
      return { data };
    } catch (error) {
      throw new Error(error.message || 'Failed to fetch suggestions');
    }
  },

  create: async (suggestion) => {
    try {
      const userProfile = await requireResolvedProfile(supabase);

      const { data, error } = await supabase
        .from('suggestions')
        .insert([
          {
            ...suggestion,
            user_id: userProfile.id,
          },
        ])
        .select();

      if (error) throw error;
      return { data: data[0] };
    } catch (error) {
      if (error instanceof ProfileResolutionError) throw error;
      throw new Error(error.message || 'Failed to create suggestion');
    }
  },

  update: async (id, updates) => {
    try {
      await requireResolvedProfile(supabase);
      const allowedFields = new Set(['title', 'description', 'map_id', 'utility_type', 'status']);
      if (!updates || Object.keys(updates).some((field) => !allowedFields.has(field))) {
        throw new Error('Unsupported suggestion fields');
      }

      const { data, error } = await supabase
        .from('suggestions')
        .update(updates)
        .eq('id', id)
        .select();

      if (error) throw error;
      return { data: data[0] };
    } catch (error) {
      if (error instanceof ProfileResolutionError) throw error;
      throw new Error(error.message || 'Failed to update suggestion');
    }
  },

  delete: async (id) => {
    try {
      await requireResolvedProfile(supabase);
      const { error } = await supabase
        .from('suggestions')
        .delete()
        .eq('id', id);

      if (error) throw error;
      return { success: true };
    } catch (error) {
      if (error instanceof ProfileResolutionError) throw error;
      throw new Error(error.message || 'Failed to delete suggestion');
    }
  },
};

const loadTicketConversations = async (ticketQuery, includeAuthorUsernames = false) => {
  const { data: tickets, error: ticketError } = await ticketQuery;
  if (ticketError) throw ticketError;
  if (!tickets.length) return { data: [] };

  const { data: messages, error: messagesError } = await supabase
    .from('ticket_messages')
    .select('*')
    .in('ticket_id', tickets.map((ticket) => ticket.id))
    .order('created_at', { ascending: true });

  if (messagesError) throw messagesError;

  let usernamesByEmail = new Map();
  if (includeAuthorUsernames) {
    const authorEmails = [...new Set(
      messages
        .filter((message) => message.author_role === 'customer')
        .map((message) => message.author_email)
        .filter(Boolean)
    )];
    if (authorEmails.length > 0) {
      const { data: users, error: usersError } = await supabase
        .from('users')
        .select('email,username')
        .in('email', authorEmails);

      if (usersError) throw usersError;
      usernamesByEmail = new Map(
        users.map((user) => [user.email.toLowerCase(), user.username])
      );
    }
  }

  const messagesByTicket = new Map();
  for (const message of messages) {
    const ticketMessages = messagesByTicket.get(message.ticket_id) || [];
    ticketMessages.push({
      ...message,
      author_username: usernamesByEmail.get(message.author_email.toLowerCase()) || null,
    });
    messagesByTicket.set(message.ticket_id, ticketMessages);
  }

  return {
    data: tickets.map((ticket) => ({
      ...ticket,
      ticket_messages: messagesByTicket.get(ticket.id) || [],
    })),
  };
};

export const ticketsAPI = {
  getMine: async (authUserId, reporterEmail) => {
    try {
      if (!authUserId) throw new Error('You must be signed in to fetch your support tickets');

      const emailPattern = typeof reporterEmail === 'string'
        ? reporterEmail.replace(/[\\%_"]/g, '\\$&')
        : '';
      const ownerFilter = `owner_id.eq.${authUserId}`;
      const legacyFilter = emailPattern
        ? `,and(owner_id.is.null,reporter_email.ilike."${emailPattern}")`
        : '';
      return await loadTicketConversations(
        supabase
          .from('tickets')
          .select('*')
          .or(`${ownerFilter}${legacyFilter}`)
          .order('updated_at', { ascending: false })
      );
    } catch (error) {
      throw new Error(error.message || 'Failed to fetch your support tickets');
    }
  },

  getAll: async () => {
    try {
      return await loadTicketConversations(
        supabase.from('tickets').select('*').order('updated_at', { ascending: false }),
        true
      );
    } catch (error) {
      throw new Error(error.message || 'Failed to fetch support tickets');
    }
  },

  create: async (ticket, captchaToken) => {
    try {
      const { data, error } = await supabase.functions.invoke('create-ticket', {
        body: { ...ticket, captchaToken },
      });
      if (error) throw error;
      return { data };
    } catch (error) {
      let message = error.message || 'Failed to create support ticket';
      if (error.context && typeof error.context.json === 'function') {
        try {
          const response = await error.context.json();
          message = response.error || message;
        } catch (responseError) {
          console.error('Could not read the support-ticket error response:', responseError);
        }
      }
      throw new Error(message);
    }
  },

  addReply: async (ticketId, message, authorRole) => {
    try {
      const { data: { user }, error: authError } = await supabase.auth.getUser();
      if (authError) throw authError;
      if (!user?.email) throw new Error('You must be signed in to reply to a ticket');

      const { data, error } = await supabase
        .from('ticket_messages')
        .insert({
          ticket_id: ticketId,
          author_id: user.id,
          author_email: user.email,
          author_role: authorRole,
          message: message.trim(),
        })
        .select()
        .single();

      if (error) throw error;
      return { data };
    } catch (error) {
      throw new Error(error.message || 'Failed to send ticket reply');
    }
  },

  updateStatus: async (ticketId, status) => {
    try {
      const { data, error } = await supabase
        .from('tickets')
        .update({ status })
        .eq('id', ticketId)
        .select()
        .single();

      if (error) throw error;
      return { data };
    } catch (error) {
      throw new Error(error.message || 'Failed to update ticket status');
    }
  },

  assign: async (ticketId, assignedTo) => {
    try {
      const { data, error } = await supabase
        .from('tickets')
        .update({ assigned_to: assignedTo })
        .eq('id', ticketId)
        .select()
        .single();

      if (error) throw error;
      return { data };
    } catch (error) {
      throw new Error(error.message || 'Failed to assign ticket');
    }
  },

  delete: async (ticketId) => {
    try {
      const { error } = await supabase
        .from('tickets')
        .delete()
        .eq('id', ticketId);

      if (error) throw error;
      return { success: true };
    } catch (error) {
      throw new Error(error.message || 'Failed to delete ticket');
    }
  },
};

// Users API
export const usersAPI = {
  getProfile: async (requestTicket) => {
    try {
      const data = await getCurrentUserProfile(supabase, requestTicket?.authUserId);
      return requestTicket ? { data, requestTicket } : { data };
    } catch (error) {
      if (error instanceof ProfileResolutionError) throw error;
      throw new Error(error.message || 'Failed to fetch profile');
    }
  },

  getById: async (userId) => {
    try {
      const { data, error } = await supabase
        .from('users')
        .select(USER_PROFILE_COLUMNS)
        .eq('id', userId)
        .single();

      if (error) throw error;
      return { data };
    } catch (error) {
      throw new Error(error.message || 'Failed to fetch user');
    }
  },

  update: async (userId, updates) => {
    try {
      const allowedFields = new Set(['username', 'steam_id', 'profile_picture']);
      if (!updates || Object.keys(updates).some((field) => !allowedFields.has(field))) {
        throw new Error('Unsupported profile fields');
      }

      const { data, error } = await supabase
        .from('users')
        .update(updates)
        .eq('id', userId)
        .select()
        .single();

      if (error) throw error;
      return { data };
    } catch (error) {
      throw new Error(error.message || 'Failed to update user');
    }
  },

  getAll: async () => {
    try {
      const { data, error } = await supabase
        .from('users')
        .select(USER_ADMIN_COLUMNS)
        .order('created_at', { ascending: false });

      if (error) throw error;
      return { data };
    } catch (error) {
      throw new Error(error.message || 'Failed to fetch users');
    }
  },

  ban: async (userId, banReason) => {
    try {
      const { data: existingUser, error: existingError } = await supabase
        .from('users')
        .select('id')
        .eq('id', userId)
        .maybeSingle();

      if (existingError) throw existingError;
      if (!existingUser) throw new Error('User not found');

      const { data, error } = await supabase
        .from('users')
        .update({
          banned: true,
          ban_reason: banReason || 'Banned by admin',
          banned_at: new Date().toISOString(),
        })
        .eq('id', userId)
        .select(USER_BAN_COLUMNS);

      if (error) throw error;
      if (!data || data.length === 0) throw new Error('User not found');

      const banResult = { data: data[0] };
      let profileSync;
      try {
        const authStore = useAuthStore.getState();
        if (banResult.data.id !== authStore.user?.id) {
          profileSync = { status: 'not_needed' };
        } else {
          const requestTicket = authStore.beginProfileSync(authStore.authUserId);
          if (!requestTicket) {
            const message = 'Could not start profile synchronization after the ban succeeded.';
            console.error(message);
            profileSync = { status: 'failed', message };
          } else {
            try {
              const {
                data: currentProfile,
                requestTicket: resolvedTicket,
              } = await usersAPI.getProfile(requestTicket);

              if (currentProfile && authStore.setUser(currentProfile, resolvedTicket)) {
                profileSync = { status: 'synchronized' };
              } else {
                const invalidated = authStore.invalidateProfile(
                  'technical_error',
                  requestTicket.authUserId,
                  requestTicket,
                );
                const status = invalidated ? 'failed' : 'not_applied';
                const message = 'The current profile response was not applied.';
                console.error(message, { status });
                profileSync = { status, message };
              }
            } catch (syncError) {
              let invalidated = false;
              let invalidationError;
              try {
                invalidated = authStore.invalidateProfile(
                  syncError?.status,
                  requestTicket.authUserId,
                  requestTicket,
                );
              } catch (error) {
                invalidationError = error;
              }

              const status = invalidated || invalidationError ? 'failed' : 'not_applied';
              const message = syncError instanceof Error
                ? syncError.message
                : 'Profile synchronization failed.';
              console.error(
                'The ban succeeded, but current profile synchronization failed:',
                syncError,
                invalidationError,
              );
              profileSync = { status, message };
            }
          }
        }
      } catch (syncError) {
        const message = syncError instanceof Error
          ? syncError.message
          : 'Profile synchronization failed.';
        console.error(
          'The ban succeeded, but current profile synchronization failed:',
          syncError,
        );
        profileSync = { status: 'failed', message };
      }

      return { ...banResult, profileSync };
    } catch (error) {
      throw new Error(error.message || 'Failed to ban user');
    }
  },

  unban: async (userId) => {
    try {
      const { data: existingUser, error: existingError } = await supabase
        .from('users')
        .select('id')
        .eq('id', userId)
        .maybeSingle();

      if (existingError) throw existingError;
      if (!existingUser) throw new Error('User not found');

      const { data, error } = await supabase
        .from('users')
        .update({
          banned: false,
          ban_reason: null,
          banned_at: null,
        })
        .eq('id', userId)
        .select(USER_BAN_COLUMNS);

      if (error) throw error;
      if (!data || data.length === 0) throw new Error('User not found');
      return { data: data[0] };
    } catch (error) {
      throw new Error(error.message || 'Failed to unban user');
    }
  },
};

export const achievementsAPI = {
  getMine: async () => {
    try {
      const { data: { user }, error: authError } = await supabase.auth.getUser();
      if (authError) throw authError;
      if (!user) throw new Error('No authenticated user');

      const { data, error } = await supabase
        .from('user_achievements')
        .select('achievement_id,unlocked_at')
        .eq('user_id', user.id)
        .order('unlocked_at', { ascending: true });

      if (error) throw error;
      return { data };
    } catch (error) {
      throw new Error(error.message || 'Failed to fetch achievements');
    }
  },

  unlock: async (achievementId) => {
    try {
      if (!['explorer', 'ticket', 'desktop', 'mobile'].includes(achievementId)) {
        throw new Error('Unsupported achievement');
      }

      const { data: { user }, error: authError } = await supabase.auth.getUser();
      if (authError) throw authError;
      if (!user) throw new Error('No authenticated user');

      const { error } = await supabase
        .from('user_achievements')
        .upsert(
          { user_id: user.id, achievement_id: achievementId },
          { onConflict: 'user_id,achievement_id', ignoreDuplicates: true }
        );

      if (error) throw error;
      return { success: true };
    } catch (error) {
      throw new Error(error.message || 'Failed to unlock achievement');
    }
  },
};

// Announcements API
export const announcementsAPI = {
  getAll: async () => {
    const { data, error } = await supabase
      .from('announcements')
      .select('*')
      .order('created_at', { ascending: false });
    if (error) throw error;
    return { data: data || [] };
  },
  create: async (announcement) => {
    const { data, error } = await supabase
      .from('announcements')
      .insert([announcement])
      .select()
      .single();
    if (error) throw error;
    return { data };
  },
  update: async (id, announcement) => {
    const { data, error } = await supabase
      .from('announcements')
      .update({ ...announcement, updated_at: new Date().toISOString() })
      .eq('id', id)
      .select()
      .single();
    if (error) throw error;
    return { data };
  },
  delete: async (id) => {
    const { error } = await supabase
      .from('announcements')
      .delete()
      .eq('id', id);
    if (error) throw error;
  },
};

// Clips API
export const clipsAPI = {
  getAll: async () => {
    try {
      const { data, error } = await supabase
        .from('clips')
        .select('*, users(username), maps(name)')
        .order('created_at', { ascending: false });

      if (error) throw error;
      return {
        data: data.map((clip) => ({
          ...clip,
          file_path: getFileUrl(clip.file_path, 'clips'),
        })),
      };
    } catch (error) {
      throw new Error(error.message || 'Failed to fetch clips');
    }
  },

  upload: async (formData) => {
    const uploadedR2Images = [];
    try {
      let fileUrl = null;
      if (formData.get('file')) {
        const file = formData.get('file');
        const safeFileName = sanitizeStorageFileName(file.name || 'file');
        if (file.type.startsWith('image/')) {
          ({ url: fileUrl } = await uploadImageToR2(supabase, file, 'clip'));
          uploadedR2Images.push(fileUrl);
        } else if (file.type.startsWith('video/')) {
          const { data: uploadData, error: uploadError } = await supabase.storage
            .from('clips')
            .upload(`${Date.now()}-${safeFileName}`, file);

          if (uploadError) throw uploadError;
          fileUrl = uploadData.path;
        } else {
          throw new Error('Only image and video files are supported');
        }
      }

      const userProfile = await requireResolvedProfile(supabase);

      const { data, error } = await supabase
        .from('clips')
        .insert([
          {
            title: formData.get('title'),
            description: formData.get('description'),
            map_id: parseInt(formData.get('map_id')),
            utility_type: formData.get('utility_type'),
            user_id: userProfile.id,
            file_path: fileUrl,
          },
        ])
        .select();

      if (error) throw error;
      return {
        data: {
          ...data[0],
          file_path: getFileUrl(data[0].file_path, 'clips'),
        },
      };
    } catch (error) {
      await deleteR2Images(supabase, uploadedR2Images);
      if (error instanceof ProfileResolutionError) throw error;
      throw new Error(error.message || 'Failed to upload clip');
    }
  },
};

// Helper to get full file URL
export const getFileUrl = (filePath, bucketName) => (
  getStoragePublicUrl(filePath, import.meta.env.VITE_SUPABASE_URL, bucketName)
);

export const getFileUrlFallbacks = (filePath) => {
  if (!filePath) return [];
  if (/^https?:\/\//i.test(filePath)) return [getFileUrl(filePath)];
  const urls = [getFileUrl(filePath)];
  const cleanPath = filePath.replace(/^\/+|\/+$/g, '');

  const encodeSegments = (path) => path.split('/').map((segment) => encodeURIComponent(segment)).join('/');

  if (cleanPath.startsWith('maps/')) {
    const objectPath = cleanPath.slice('maps/'.length);
    urls.push(`${import.meta.env.VITE_SUPABASE_URL}/storage/v1/object/public/utility-points/${encodeSegments(objectPath)}`);
  }

  if (cleanPath.startsWith('utility-points/')) {
    const objectPath = cleanPath.slice('utility-points/'.length);
    urls.push(`${import.meta.env.VITE_SUPABASE_URL}/storage/v1/object/public/maps/${encodeSegments(objectPath)}`);
  }

  if (!cleanPath.startsWith('maps/') && !cleanPath.startsWith('utility-points/')) {
    urls.push(`${import.meta.env.VITE_SUPABASE_URL}/storage/v1/object/public/utility-points/${encodeSegments(cleanPath)}`);
    urls.push(`${import.meta.env.VITE_SUPABASE_URL}/storage/v1/object/public/maps/${encodeSegments(cleanPath)}`);
  }

  return urls.filter(Boolean);
};
