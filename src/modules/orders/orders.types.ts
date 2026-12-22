export type OrderStatus = 'PLACED' | 'ACCEPTED' | 'READY' | 'PICKED_UP' | 'DELIVERED' | 'CANCELLED';

export type PaymentStatus = 'PENDING' | 'SUCCEEDED' | 'FAILED' | 'REFUNDED';

export interface OrderItemResponse {
  menu_item_id: string;
  item_name: string;
  quantity: number;
  unit_price_minor: number;
}

export interface OrderResponse {
  id: string;
  status: OrderStatus;
  payment_status: PaymentStatus;
  total: number;
  currency: 'INR';
  restaurant_id: string;
  items: OrderItemResponse[];
  delivery_location: {
    lat: number;
    lng: number;
  };
  assigned_rider_id?: string;
  version: number;
  created_at: string;
  updated_at: string;
}
