"""Track the face with a PID controller and decide what to say."""
from rclpy.node import Node


class TrackerNode(Node):
    def __init__(self):
        super().__init__('tracker_node')
        self.kp = self.declare_parameter('kp', 0.8).value
        self.ki = self.declare_parameter('ki', 0.05).value
        self.kd = self.declare_parameter('kd', 0.1).value
        self.create_subscription(Point, '/face_pos', self.on_face, 10)
        self.create_subscription(Bool, '/estop', self.on_estop, 10)
        self.cmd = self.create_publisher(Twist, '/cmd_vel', 10)
        self.say = self.create_publisher(String, '/say', 10)
        self.create_timer(0.01, self.control_step)
        self.target = None
        self.integral = 0.0
        self.stopped = False

    def on_face(self, pos):
        if self.target is None:
            self.say.publish("hello")
        self.target = pos

    def on_estop(self, msg):
        self.stopped = msg

    def control_step(self):
        if self.stopped or self.target is None:
            return
        error = self.target
        self.integral += error
        self.cmd.publish(self.pid(error))

    def pid(self, error):
        return self.kp * error + self.ki * self.integral
